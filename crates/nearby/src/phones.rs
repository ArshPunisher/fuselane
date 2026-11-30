//! Who is on the phone page: each phone that opened the link, its name, its
//! messages and the files put up for it. Plain state, no I/O (the page in
//! `web.rs` serves it), so the rules here are tested without a network.

use std::collections::{HashMap, HashSet, VecDeque};
use std::net::IpAddr;
use std::path::PathBuf;
use std::time::{Duration, Instant};

/// The phone page's limits.
#[derive(Debug, Clone, Copy)]
pub struct Tuning {
    /// Phones at once; the longest gone makes room for a new one.
    pub phones: usize,
    /// A phone that hasn't asked for this long has left (the page asks every 3 s).
    pub left_after: Duration,
    /// Messages and bytes kept per phone; the oldest go first.
    pub messages: usize,
    pub message_bytes: usize,
    /// Ids of its messages kept, longer than the messages: a retry can come late.
    pub heard: usize,
    /// Files it sent that the page still lists.
    pub sent: usize,
    /// Characters of a name typed on the phone, and of one given on the computer.
    pub name: usize,
    pub alias: usize,
}

pub const TUNING: Tuning = Tuning {
    phones: 20,
    left_after: Duration::from_secs(15),
    messages: 200,
    heard: 1000,
    message_bytes: 1 << 20,
    sent: 100,
    name: 24,
    alias: 40,
};

/// A file offered to a phone.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Offer {
    pub id: String,
    pub path: PathBuf,
    pub name: String,
    pub size: u64,
}

/// A file a phone sent here, as its page lists it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Sent {
    pub id: String,
    pub name: String,
    pub size: u64,
    /// The id the phone gave it: sent again (the answer got lost), it's known.
    #[serde(rename = "as")]
    pub sent_as: Option<String>,
}

/// A message in a phone's chat.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Message {
    pub n: u64,
    /// "pc" or "me", as the phone sees it.
    pub from: &'static str,
    pub text: String,
    /// Milliseconds since 1970.
    pub at: u64,
    /// The phone's own id for it, so sending it again adds nothing.
    #[serde(skip)]
    pub sent_as: Option<String>,
}

/// A phone, for the app to show.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Phone {
    pub id: String,
    pub name: String,
    /// "phone" or "tablet" or "computer"
    pub kind: &'static str,
    /// iPhone, iPad, Android, Phone, Computer
    pub model: &'static str,
    /// How long ago it left; None while it's here.
    pub left: Option<Duration>,
    /// A phone that left and may be this one: the same model at the same address.
    /// Only a guess (phones can share an address), so a person decides.
    pub maybe: Option<String>,
}

#[derive(Debug)]
struct Entry {
    id: String,
    /// More than one when scans of the same phone were put together.
    keys: Vec<String>,
    ip: Option<IpAddr>,
    /// Phones it was said not to be.
    not: HashSet<String>,
    /// Changes when its chat is put together with another's: the page starts over.
    chat: u64,
    model: &'static str,
    label: String,
    /// Named on the computer: that name wins over one typed on the phone.
    aliased: bool,
    seen: Instant,
    messages: VecDeque<Message>,
    /// Messages from it by the id it gave: their number and time.
    heard: VecDeque<(String, u64, u64)>,
    offers: Vec<Offer>,
    /// With the order it came in, across every phone.
    sent: VecDeque<(u64, Sent)>,
    /// Something went either way. A phone that came, did nothing and left isn't
    /// listed: a code scanner opens a fresh browser on every scan.
    used: bool,
}

impl Entry {
    fn left(&self) -> bool {
        self.seen.elapsed() >= TUNING.left_after
    }

    /// Keeps the newest messages within the limits.
    fn trim(&mut self) {
        let mut bytes: usize = self.messages.iter().map(|m| m.text.len()).sum();
        while self.messages.len() > TUNING.messages
            || (bytes > TUNING.message_bytes && self.messages.len() > 1)
        {
            if let Some(old) = self.messages.pop_front() {
                bytes -= old.text.len();
            }
        }
    }

    fn forgotten(&self) -> bool {
        self.left() && !self.used
    }
}

/// Who a request comes from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Who {
    Phone(String),
    /// Taken off the page on the computer.
    Removed,
    Stranger,
}

#[derive(Debug, Default)]
pub struct Phones {
    list: Vec<Entry>,
    removed: HashSet<String>,
    next: u64,
    /// Phones put together with another: what they are now. A request that began
    /// before that ends as who it is after it.
    became: HashMap<String, String>,
    /// Files that came, for their order.
    came: u64,
}

/// The kind of device behind a browser's User-Agent. `touch`: the page says the
/// screen is touched (an iPad's browser calls itself a Mac).
pub fn model(user_agent: &str, touch: bool) -> &'static str {
    let has = |s: &str| user_agent.contains(s);
    if has("iPhone") {
        "iPhone"
    } else if has("iPad") || (has("Macintosh") && touch) {
        "iPad"
    } else if has("Android") {
        if has("Mobile") {
            "Android phone"
        } else {
            "Android tablet"
        }
    } else if has("Macintosh") || has("Windows NT") || has("X11") {
        "Computer"
    } else {
        "Phone"
    }
}

fn kind(model: &str) -> &'static str {
    match model {
        "iPad" | "Android tablet" => "tablet",
        "Computer" => "computer",
        _ => "phone",
    }
}

/// A typed name made safe to show: no control or direction-changing characters,
/// single spaces, at most `max` characters.
pub fn clean_name(name: &str, max: usize) -> String {
    let ok = |c: char| {
        !c.is_control()
            && !matches!(c, '\u{61c}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}'
                | '\u{2060}'..='\u{2069}' | '\u{feff}' | '\u{2028}' | '\u{2029}')
    };
    let spaced: String = name
        .chars()
        .map(|c| if c.is_whitespace() { ' ' } else { c })
        .filter(|c| ok(*c))
        .collect();
    let words: Vec<&str> = spaced.split_whitespace().collect();
    let joined: String = words.join(" ").chars().take(max).collect();
    joined.trim_end().to_string()
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default()
}

impl Phones {
    /// Who `id` is now (see `became`).
    pub fn now(&self, id: &str) -> String {
        let mut id = id;
        while let Some(next) = self.became.get(id) {
            id = next;
        }
        id.to_string()
    }

    fn at(&self, id: &str) -> Option<&Entry> {
        self.list.iter().find(|p| p.id == id)
    }

    fn at_mut(&mut self, id: &str) -> Option<&mut Entry> {
        self.list.iter_mut().find(|p| p.id == id)
    }

    /// `want`, or "want 2", "want 3"… when another phone has that name.
    fn free_label(&self, want: &str, me: Option<&str>) -> String {
        let taken = |x: &str| {
            self.list
                .iter()
                .any(|p| Some(p.id.as_str()) != me && p.label.to_lowercase() == x.to_lowercase())
        };
        if !taken(want) {
            return want.to_string();
        }
        (2..)
            .map(|n| format!("{want} {n}"))
            .find(|x| !taken(x))
            .unwrap_or_else(|| want.to_string())
    }

    /// "Arsh's iPhone", or just "iPhone" without a name.
    fn label(&self, name: &str, model: &str, me: Option<&str>) -> String {
        let name = clean_name(name, TUNING.name);
        let want = if name.is_empty() {
            model.to_string()
        } else {
            format!("{name}'s {model}")
        };
        self.free_label(&want, me)
    }

    /// A new phone. `None` when the page is full of phones that are here now.
    pub fn join(
        &mut self,
        id: String,
        key: String,
        model: &'static str,
        name: &str,
        ip: Option<IpAddr>,
    ) -> bool {
        self.list.retain(|p| !p.forgotten());
        if self.list.len() >= TUNING.phones {
            let gone = self
                .list
                .iter()
                .enumerate()
                .filter(|(_, p)| p.seen.elapsed() >= TUNING.left_after)
                .min_by_key(|(_, p)| p.seen)
                .map(|(i, _)| i);
            match gone {
                Some(i) => {
                    self.list.remove(i);
                }
                None => return false,
            }
        }
        let label = self.label(name, model, None);
        self.list.push(Entry {
            id,
            keys: vec![key],
            ip,
            not: HashSet::new(),
            chat: 0,
            model,
            label,
            aliased: false,
            seen: Instant::now(),
            messages: VecDeque::new(),
            heard: VecDeque::new(),
            offers: vec![],
            sent: VecDeque::new(),
            used: false,
        });
        true
    }

    /// Who holds `key`.
    pub fn who(&self, key: Option<&str>) -> Who {
        let Some(key) = key else { return Who::Stranger };
        if let Some(p) = self.list.iter().find(|p| p.keys.iter().any(|k| k == key)) {
            return Who::Phone(p.id.clone());
        }
        if self.removed.contains(key) {
            return Who::Removed;
        }
        Who::Stranger
    }

    /// Marks a phone as here. True when it had left (the app shows it again).
    pub fn touch(&mut self, id: &str) -> bool {
        match self.at_mut(id) {
            Some(p) => {
                let was_gone = p.seen.elapsed() >= TUNING.left_after;
                p.seen = Instant::now();
                was_gone
            }
            None => false,
        }
    }

    /// The name typed on the phone. Ignored once the computer named it.
    pub fn name(&mut self, id: &str, name: &str) -> Option<String> {
        let p = self.at(id)?;
        if !p.aliased {
            let label = self.label(name, p.model, Some(id));
            self.at_mut(id)?.label = label;
        }
        self.at(id).map(|p| p.label.clone())
    }

    /// The name given on the computer. `None` when it's blank or the phone is gone.
    pub fn rename(&mut self, id: &str, name: &str) -> Option<String> {
        let name = clean_name(name, TUNING.alias);
        if name.is_empty() {
            return None;
        }
        self.at(id)?;
        let label = self.free_label(&name, Some(id));
        let p = self.at_mut(id)?;
        p.label = label.clone();
        p.aliased = true;
        Some(label)
    }

    /// Takes a phone off the page; its key is told so from now on.
    pub fn remove(&mut self, id: &str) -> bool {
        let Some(i) = self.list.iter().position(|p| p.id == id) else {
            return false;
        };
        let p = self.list.remove(i);
        self.removed.extend(p.keys);
        true
    }

    pub fn list(&self) -> Vec<Phone> {
        self.list
            .iter()
            .filter(|p| !p.forgotten())
            .map(|p| {
                let ago = p.seen.elapsed();
                Phone {
                    id: p.id.clone(),
                    name: p.label.clone(),
                    kind: kind(p.model),
                    model: p.model,
                    left: (ago >= TUNING.left_after).then_some(ago),
                    maybe: self.maybe(p),
                }
            })
            .collect()
    }

    /// The phone that left and may be `p`: the last one of its model at its address.
    fn maybe(&self, p: &Entry) -> Option<String> {
        if p.left() || p.ip.is_none() {
            return None;
        }
        self.list
            .iter()
            .filter(|o| {
                o.id != p.id
                    && o.left()
                    && o.used
                    && o.ip == p.ip
                    && o.model == p.model
                    && !p.not.contains(&o.id)
            })
            .max_by_key(|o| o.seen)
            .map(|o| o.id.clone())
    }

    /// They're the same phone, a person said: `old`'s chat, files and name go on in
    /// `id`, and a browser that still has `old`'s key is `id` from now on. Only for
    /// the phone it may be (`maybe`), so a stale answer can't join two others.
    pub fn merge(&mut self, id: &str, old: &str) -> bool {
        let fits = self
            .at(id)
            .is_some_and(|p| self.maybe(p).as_deref() == Some(old));
        if !fits {
            return false;
        }
        let Some(i) = self.list.iter().position(|p| p.id == old) else {
            return false;
        };
        let gone = self.list.remove(i);
        self.became.insert(old.to_string(), id.to_string());
        let Some(p) = self.at_mut(id) else {
            return false;
        };
        p.keys.extend(gone.keys);
        p.messages.extend(gone.messages);
        p.heard.extend(gone.heard);
        p.heard.make_contiguous().sort_by_key(|h| h.1);
        while p.heard.len() > TUNING.heard {
            p.heard.pop_front();
        }
        p.messages.make_contiguous().sort_by_key(|m| m.n);
        p.offers.splice(0..0, gone.offers);
        p.sent.extend(gone.sent);
        p.sent.make_contiguous().sort_by_key(|s| s.0);
        while p.sent.len() > TUNING.sent {
            p.sent.pop_front();
        }
        p.not.extend(gone.not);
        p.used = true;
        // Past both, so a browser with either key sees that it changed.
        p.chat = p.chat.max(gone.chat) + 1;
        if !p.aliased {
            p.label = gone.label;
            p.aliased = gone.aliased;
        }
        p.trim();
        true
    }

    /// They're two phones, a person said: not asked again.
    pub fn different(&mut self, id: &str, old: &str) -> bool {
        match self.at_mut(id) {
            Some(p) => p.not.insert(old.to_string()),
            None => false,
        }
    }

    /// Changes when the page must read its chat from the start.
    pub fn chat_of(&self, id: &str) -> u64 {
        self.at(id).map_or(0, |p| p.chat)
    }

    pub fn label_of(&self, id: &str) -> Option<String> {
        self.at(id).map(|p| p.label.clone())
    }

    pub fn model_of(&self, id: &str) -> Option<&'static str> {
        self.at(id).map(|p| p.model)
    }

    /// Adds a message to a phone's chat; the oldest make room.
    pub fn say(&mut self, id: &str, from: &'static str, text: &str) -> Option<Message> {
        self.next += 1;
        let m = Message {
            n: self.next,
            from,
            text: text.to_string(),
            at: now_ms(),
            sent_as: None,
        };
        let p = self.at_mut(id)?;
        p.used = true;
        p.messages.push_back(m.clone());
        p.trim();
        Some(m)
    }

    /// A message from a phone, under the id it gave. Sent again (the answer got
    /// lost), it's the one already here, and false.
    pub fn hear(&mut self, id: &str, text: &str, sent_as: Option<&str>) -> Option<(Message, bool)> {
        if let Some(key) = sent_as
            && let Some((_, n, at)) = self.at(id)?.heard.iter().find(|h| h.0 == key)
        {
            let m = Message {
                n: *n,
                from: "me",
                text: text.to_string(),
                at: *at,
                sent_as: Some(key.to_string()),
            };
            return Some((m, false));
        }
        let mut m = self.say(id, "me", text)?;
        m.sent_as = sent_as.map(str::to_string);
        let p = self.at_mut(id)?;
        if let Some(last) = p.messages.back_mut() {
            last.sent_as.clone_from(&m.sent_as);
        }
        if let Some(key) = &m.sent_as {
            p.heard.push_back((key.clone(), m.n, m.at));
            if p.heard.len() > TUNING.heard {
                p.heard.pop_front();
            }
        }
        Some((m, true))
    }

    /// The messages after number `after`.
    pub fn messages(&self, id: &str, after: u64) -> Vec<Message> {
        self.at(id)
            .map(|p| p.messages.iter().filter(|m| m.n > after).cloned().collect())
            .unwrap_or_default()
    }

    pub fn offer(&mut self, id: &str, offer: Offer) -> bool {
        match self.at_mut(id) {
            Some(p) => {
                p.used = true;
                p.offers.push(offer);
                true
            }
            None => false,
        }
    }

    /// Takes an offered file back, from whichever phone has it.
    pub fn unoffer(&mut self, offer: &str) {
        for p in &mut self.list {
            p.offers.retain(|o| o.id != offer);
        }
    }

    /// A file it sent arrived.
    pub fn sent(&mut self, id: &str, file: Sent) {
        self.came += 1;
        let n = self.came;
        if let Some(p) = self.at_mut(id) {
            p.used = true;
            p.sent.push_back((n, file));
            if p.sent.len() > TUNING.sent {
                p.sent.pop_front();
            }
        }
    }

    /// The file it sent under this id, when it has come.
    pub fn came_as(&self, id: &str, sent_as: &str) -> Option<Sent> {
        self.at(id)?
            .sent
            .iter()
            .find(|s| s.1.sent_as.as_deref() == Some(sent_as))
            .map(|s| s.1.clone())
    }

    /// What it sent, newest first.
    pub fn sent_by(&self, id: &str) -> Vec<Sent> {
        self.at(id)
            .map(|p| p.sent.iter().rev().map(|s| s.1.clone()).collect())
            .unwrap_or_default()
    }

    /// Whether this phone is here and the file is still offered to it.
    pub fn has_offer(&self, id: &str, offer: &str) -> bool {
        self.at(id)
            .is_some_and(|p| p.offers.iter().any(|o| o.id == offer))
    }

    /// What's offered to this phone, and to no other.
    pub fn offers(&self, id: &str) -> Vec<Offer> {
        self.at(id).map(|p| p.offers.clone()).unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]
    use super::*;

    fn with(n: usize) -> Phones {
        let mut p = Phones::default();
        for i in 0..n {
            assert!(p.join(format!("p{i}"), format!("k{i}"), "iPhone", "", None));
        }
        p
    }

    fn names(p: &Phones) -> Vec<String> {
        p.list().into_iter().map(|x| x.name).collect()
    }

    #[test]
    fn phones_are_named_by_kind_then_by_the_typed_name_then_by_the_computer() {
        let mut p = with(2);
        assert_eq!(names(&p), ["iPhone", "iPhone 2"]);
        assert_eq!(p.name("p1", " Arsh ").unwrap(), "Arsh's iPhone");
        // The same name again is numbered, and typing it twice changes nothing.
        assert_eq!(p.name("p0", "arsh").unwrap(), "arsh's iPhone 2");
        assert_eq!(p.name("p1", "Arsh").unwrap(), "Arsh's iPhone");
        // The computer's name wins from then on.
        assert_eq!(p.rename("p0", "Front desk").unwrap(), "Front desk");
        assert_eq!(p.name("p0", "Someone").unwrap(), "Front desk");
        assert_eq!(p.rename("p1", "front desk").unwrap(), "front desk 2");
        assert_eq!(p.rename("p1", " \u{202e} "), None);
        assert_eq!(p.rename("nope", "x"), None);
    }

    #[test]
    fn names_are_cleaned() {
        assert_eq!(clean_name("  a\n\tb \u{202e}c\u{200b}\u{7} ", 24), "a b c");
        assert_eq!(clean_name("é".repeat(60).as_str(), 24).chars().count(), 24);
        assert_eq!(clean_name("\u{feff}\u{2066}", 24), "");
        assert_eq!(clean_name("12345 789", 6), "12345");
        assert_eq!(clean_name("a\u{61c}b", 24), "ab");
        assert_eq!(clean_name("عربي עברית", 24), "عربي עברית");
    }

    #[test]
    fn the_browser_says_what_kind_of_device_it_is() {
        let ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605";
        assert_eq!(model(ua, false), "Computer");
        assert_eq!(model(ua, true), "iPad");
        assert_eq!(model("(iPhone; CPU iPhone OS 26_0)", true), "iPhone");
        assert_eq!(
            model("(Linux; Android 16; K) Mobile Safari", true),
            "Android phone"
        );
        assert_eq!(
            model("(Linux; Android 16; K) Safari", true),
            "Android tablet"
        );
        assert_eq!(model("", false), "Phone");
    }

    #[test]
    fn a_key_opens_only_its_own_phone_and_a_removed_one_is_told() {
        let mut p = with(2);
        assert_eq!(p.who(Some("k1")), Who::Phone("p1".into()));
        assert_eq!(p.who(None), Who::Stranger);
        assert_eq!(p.who(Some("")), Who::Stranger);
        assert!(p.remove("p1"));
        assert!(!p.remove("p1"));
        assert_eq!(p.who(Some("k1")), Who::Removed);
        assert_eq!(p.who(Some("k0")), Who::Phone("p0".into()));
    }

    #[test]
    fn each_phone_has_its_own_chat_and_files() {
        let mut p = with(2);
        let a = p.say("p0", "pc", "hi").unwrap();
        p.say("p1", "me", "other").unwrap();
        assert_eq!(p.messages("p0", 0).len(), 1);
        assert!(p.messages("p0", a.n).is_empty());
        assert_eq!(p.say("nope", "pc", "x"), None);
        let o = Offer {
            id: "o1".into(),
            path: "/x".into(),
            name: "x".into(),
            size: 1,
        };
        assert!(p.offer("p0", o.clone()));
        assert!(!p.offer("nope", o));
        assert_eq!((p.offers("p0").len(), p.offers("p1").len()), (1, 0));
        p.unoffer("o1");
        assert!(p.offers("p0").is_empty());
    }

    #[test]
    fn a_message_sent_again_under_its_id_is_the_same_one() {
        let mut p = with(2);
        let (a, new) = p.hear("p0", "hi", Some("x1")).unwrap();
        assert!(new);
        let (b, new) = p.hear("p0", "hi", Some("x1")).unwrap();
        assert!(!new && a.n == b.n);
        assert!(
            p.hear("p1", "hi", Some("x1")).unwrap().1,
            "another phone's id"
        );
        assert!(p.hear("p0", "hi", None).unwrap().1);
        assert_eq!(p.messages("p0", 0).len(), 2);
        assert!(p.hear("gone", "hi", Some("x1")).is_none());
    }

    #[test]
    fn a_chat_stays_small() {
        let mut p = with(1);
        for i in 0..TUNING.messages + 5 {
            p.say("p0", "me", &i.to_string());
        }
        let m = p.messages("p0", 0);
        assert_eq!((m.len(), m[0].text.as_str()), (TUNING.messages, "5"));
        let big = "a".repeat(64 * 1024);
        for _ in 0..40 {
            p.say("p0", "me", &big);
        }
        let bytes: usize = p.messages("p0", 0).iter().map(|m| m.text.len()).sum();
        assert!(bytes <= TUNING.message_bytes, "{bytes}");
    }

    #[test]
    fn a_phone_that_did_nothing_and_left_is_not_listed_and_frees_its_name() {
        let mut p = with(3);
        let Some(long_ago) = Instant::now().checked_sub(TUNING.left_after * 2) else {
            return; // a machine that just started
        };
        p.say("p1", "me", "hi");
        for e in &mut p.list {
            e.seen = long_ago;
        }
        assert_eq!(names(&p), ["iPhone 2"], "only the one that said something");
        // Back with its key before anyone else came, it's listed again.
        assert!(p.touch("p0"));
        assert_eq!(names(&p), ["iPhone", "iPhone 2"]);
        assert!(p.join("p9".into(), "k9".into(), "iPhone", "", None));
        assert_eq!(names(&p), ["iPhone", "iPhone 2", "iPhone 3"]);
        assert_eq!(p.who(Some("k2")), Who::Stranger);
    }

    #[test]
    fn what_a_phone_sent_is_listed_newest_first_and_stays_short() {
        let mut p = with(2);
        for i in 0..TUNING.sent + 3 {
            p.sent(
                "p0",
                Sent {
                    id: format!("s{i}"),
                    name: "a.jpg".into(),
                    size: 1,
                    sent_as: None,
                },
            );
        }
        let s = p.sent_by("p0");
        assert_eq!((s.len(), s[0].id.as_str()), (TUNING.sent, "s102"));
        assert!(p.sent_by("p1").is_empty());
    }

    fn away(p: &mut Phones, i: usize) -> bool {
        match Instant::now().checked_sub(TUNING.left_after * 2) {
            Some(t) => {
                p.list[i].seen = t;
                true
            }
            None => false, // a machine that just started
        }
    }

    #[test]
    fn a_rescan_may_be_the_phone_that_left_and_goes_on_only_when_a_person_says_so() {
        let ip = |n: u8| Some(IpAddr::from([192, 168, 1, n]));
        let mut p = Phones::default();
        p.join("a".into(), "ka".into(), "iPhone", "Arsh", ip(7));
        p.say("a", "me", "one");
        p.sent(
            "a",
            Sent {
                id: "s".into(),
                name: "x.jpg".into(),
                size: 1,
                sent_as: None,
            },
        );
        p.join("b".into(), "kb".into(), "iPhone", "", ip(7));
        p.say("b", "pc", "two");
        let maybe = |p: &Phones, id: &str| p.list().into_iter().find(|x| x.id == id).unwrap().maybe;
        assert_eq!(maybe(&p, "b"), None, "both are here: two phones");
        assert!(!p.merge("b", "a"));
        if !away(&mut p, 0) {
            return;
        }
        assert_eq!(maybe(&p, "b").as_deref(), Some("a"));
        // Nothing of it shows before a person says so.
        assert_eq!(p.messages("b", 0).len(), 1);
        // Another address, another model: never.
        p.join("c".into(), "kc".into(), "iPhone", "", ip(8));
        p.join("d".into(), "kd".into(), "iPad", "", ip(7));
        p.join("e".into(), "ke".into(), "iPhone", "", None);
        for x in ["c", "d", "e"] {
            assert_eq!(maybe(&p, x), None, "{x}");
            assert!(!p.merge(x, "a"));
        }
        assert!(p.merge("b", "a"));
        let said: Vec<String> = p.messages("b", 0).into_iter().map(|m| m.text).collect();
        assert_eq!(said, ["one", "two"]);
        assert_eq!(p.sent_by("b").len(), 1);
        assert_eq!(p.label_of("b").unwrap(), "Arsh's iPhone");
        assert_eq!(p.chat_of("b"), 1);
        assert_eq!(p.who(Some("ka")), Who::Phone("b".into()));
        assert!(p.at("a").is_none());
        // Removing it ends every key it has.
        assert!(p.remove("b"));
        assert_eq!(p.who(Some("ka")), Who::Removed);
        assert_eq!(p.who(Some("kb")), Who::Removed);
    }

    #[test]
    fn a_message_sent_again_is_known_after_its_chat_moved_on() {
        let mut p = with(1);
        let (first, new) = p.hear("p0", "hello", Some("k")).unwrap();
        assert!(new);
        for i in 0..TUNING.messages + 5 {
            p.hear("p0", "more", Some(&format!("m{i}")));
        }
        assert!(p.messages("p0", 0).iter().all(|m| m.n != first.n));
        let (again, new) = p.hear("p0", "hello", Some("k")).unwrap();
        assert_eq!((again.n, again.at, new), (first.n, first.at, false));
    }

    #[test]
    fn a_phone_said_to_be_another_one_is_not_asked_about_again() {
        let ip = Some(IpAddr::from([10, 0, 0, 2]));
        let mut p = Phones::default();
        for x in ["a", "b", "c"] {
            p.join(x.into(), format!("k{x}"), "iPhone", "", ip);
            p.say(x, "me", "hi");
        }
        if !away(&mut p, 0) || !away(&mut p, 1) {
            return;
        }
        // The one that left last is the likelier.
        p.list[1].seen += Duration::from_secs(2);
        assert_eq!(p.list()[2].maybe.as_deref(), Some("b"));
        assert!(p.different("c", "b"));
        assert_eq!(p.list()[2].maybe.as_deref(), Some("a"));
        assert!(!p.merge("c", "b"));
        assert!(p.different("c", "a"));
        assert_eq!(p.list()[2].maybe, None);
        // A name given on the computer stays.
        p.rename("c", "Door");
        p.list[2].not.clear();
        // Its chat was read again before: the number is new to both browsers. And
        // what they sent in turns stays in the order it came.
        p.list[1].chat = 4;
        for (who, id) in [("b", "1"), ("c", "2"), ("b", "3")] {
            p.sent(
                who,
                Sent {
                    id: id.into(),
                    name: "x".into(),
                    size: 1,
                    sent_as: None,
                },
            );
        }
        assert!(p.merge("c", "b"));
        assert_eq!(p.chat_of("c"), 5);
        assert_eq!((p.now("b"), p.now("c")), ("c".into(), "c".into()));
        let sent: Vec<String> = p.sent_by("c").into_iter().map(|s| s.id).collect();
        assert_eq!(sent, ["3", "2", "1"]);
        assert_eq!(p.label_of("c").unwrap(), "Door");
        assert!(!p.different("gone", "a"));
    }

    #[test]
    fn a_full_page_takes_a_new_phone_only_in_place_of_one_that_left() {
        let mut p = with(TUNING.phones);
        assert!(!p.join("new".into(), "kn".into(), "iPad", "", None));
        let Some(long_ago) = Instant::now().checked_sub(TUNING.left_after * 2) else {
            return; // a machine that just started
        };
        p.list[3].seen = long_ago;
        p.list[3].used = true;
        assert!(p.list()[3].left.is_some());
        assert!(p.join("new".into(), "kn".into(), "iPad", "", None));
        assert_eq!(p.list().len(), TUNING.phones);
        p.list[0].used = true;
        assert_eq!(p.who(Some("k3")), Who::Stranger, "it can join again");
        p.list[0].seen = long_ago;
        assert!(p.touch("p0"), "back again");
        assert!(!p.touch("p0"));
    }
}
