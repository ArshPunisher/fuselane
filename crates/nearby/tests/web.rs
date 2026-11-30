//! The phone page: token, uploads, offers, and what a browser would do.

#![allow(clippy::unwrap_used, clippy::expect_used)] // test-only file (CLAUDE.md)

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use fuselane_nearby::web::{Offer, PageHost, PhonePage};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[derive(Default)]
struct Log(Mutex<Vec<Result<PathBuf, String>>>);

impl PageHost for Log {
    fn receiving(&self, _: &str, _: &str, _: &str, _: u64) {}
    fn progress(&self, _: &str, _: u64) {}
    fn received(&self, _: &str, r: Result<PathBuf, String>) {
        self.0.lock().unwrap().push(r);
    }
}

async fn http(page: &PhonePage, head: &str, body: &[u8]) -> (u16, Vec<u8>) {
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", page.addr.port()))
        .await
        .unwrap();
    s.write_all(head.as_bytes()).await.unwrap();
    s.write_all(body).await.unwrap();
    let mut out = vec![];
    s.read_to_end(&mut out).await.unwrap();
    let split = out.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
    let code = String::from_utf8_lossy(&out[9..12]).parse().unwrap();
    (code, out[split + 4..].to_vec())
}

/// The same, with the reply's headers.
async fn raw(page: &PhonePage, head: &str, body: &[u8]) -> String {
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", page.addr.port()))
        .await
        .unwrap();
    s.write_all(head.as_bytes()).await.unwrap();
    s.write_all(body).await.unwrap();
    let mut out = vec![];
    s.read_to_end(&mut out).await.unwrap();
    String::from_utf8_lossy(&out).into_owned()
}

/// Opens the page as a phone: its cookie line for later requests.
async fn join(page: &PhonePage, agent: &str) -> String {
    let body = r#"{"touch":true}"#;
    let head = format!(
        "POST /p/{}/join HTTP/1.1\r\nHost: x\r\nUser-Agent: {agent}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        page.token(),
        body.len()
    );
    let reply = raw(page, &head, body.as_bytes()).await;
    assert!(reply.starts_with("HTTP/1.1 200"), "{reply}");
    let set = reply
        .lines()
        .find_map(|l| l.strip_prefix("set-cookie: "))
        .unwrap();
    assert!(set.contains("HttpOnly") && set.contains("SameSite=Strict"));
    assert!(set.contains(&format!("Path=/p/{}", page.token())));
    format!("Cookie: {}\r\n", set.split(';').next().unwrap())
}

/// A request head as that phone.
fn with(cookie: &str, head: &str) -> String {
    head.replacen("Host: x\r\n", &format!("Host: x\r\n{cookie}"), 1)
}

fn get(path: &str) -> String {
    format!("GET {path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
}

#[tokio::test]
async fn the_page_needs_its_token_and_files_go_both_ways() {
    let inbox = tempfile::tempdir().unwrap();
    let log = Arc::new(Log::default());
    let page = PhonePage::start(
        log.clone(),
        inbox.path().to_path_buf(),
        "Arsh's <MacBook>".into(),
    )
    .await
    .unwrap();
    let base = format!("/p/{}", page.token());
    assert!(page.url("192.168.1.24".parse().unwrap()).ends_with(&base));

    // Without the token there's nothing.
    assert_eq!(http(&page, &get("/"), b"").await.0, 404);
    assert_eq!(http(&page, &get("/p/wrong"), b"").await.0, 404);
    let (code, html) = http(&page, &get(&base), b"").await;
    let html = String::from_utf8(html).unwrap();
    assert_eq!(code, 200);
    assert!(
        html.contains("Arsh&#39;s &lt;MacBook&gt;"),
        "the name is escaped"
    );

    assert!(!html.contains("{{"), "every blank is filled in");
    // Looking at the page makes nobody; only its own script joins.
    assert!(page.phones().is_empty());
    let (code, _) = http(&page, &get(&format!("{base}/poll")), b"").await;
    assert_eq!(code, 401);
    let me = join(&page, "(iPhone; CPU iPhone OS 26_0)").await;
    let phone = page.phones()[0].id.clone();

    // An upload lands under a free name.
    std::fs::write(inbox.path().join("photo.jpg"), b"old").unwrap();
    let data = vec![42u8; 700_000];
    let head = format!(
        "POST {base}/upload?name=photo.jpg HTTP/1.1\r\nHost: x\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        data.len()
    );
    let none = post(&format!("{base}/upload?name=photo.jpg"), 0);
    assert_eq!(http(&page, &none, b"").await.0, 401, "not without a key");
    assert_eq!(http(&page, &with(&me, &head), &data).await.0, 200);
    assert_eq!(
        std::fs::read(inbox.path().join("photo (2).jpg")).unwrap(),
        data
    );
    assert_eq!(
        std::fs::read(inbox.path().join("photo.jpg")).unwrap(),
        b"old"
    );

    // A short upload or a bad name leaves nothing behind.
    let head = format!(
        "POST {base}/upload?name=cut.bin HTTP/1.1\r\nHost: x\r\nContent-Length: 1000\r\nConnection: close\r\n\r\n"
    );
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", page.addr.port()))
        .await
        .unwrap();
    s.write_all(with(&me, &head).as_bytes()).await.unwrap();
    s.write_all(&[1u8; 10]).await.unwrap();
    drop(s);
    let bad = format!(
        "POST {base}/upload?name=..%2F.ssh HTTP/1.1\r\nHost: x\r\nContent-Length: 1\r\nConnection: close\r\n\r\n"
    );
    assert_eq!(http(&page, &with(&me, &bad), b"x").await.0, 400);
    for _ in 0..100 {
        if log.0.lock().unwrap().len() >= 2 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let names: Vec<String> = std::fs::read_dir(inbox.path())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert!(
        names
            .iter()
            .all(|n| !n.contains("fuselane-part") && n != "cut.bin"),
        "{names:?}"
    );

    // Offered files are listed and download exactly.
    let out = tempfile::tempdir().unwrap();
    let file = out.path().join("Boarding pass.pdf");
    std::fs::write(&file, b"%PDF-1.7 boarding").unwrap();
    let offer = Offer {
        id: "o1".into(),
        path: file,
        name: "Boarding pass.pdf".into(),
        size: 17,
    };
    assert!(!page.offer("nobody", offer.clone()));
    assert!(page.offer(&phone, offer));
    let poll = with(&me, &get(&format!("{base}/poll")));
    let (_, list) = http(&page, &poll, b"").await;
    assert!(
        String::from_utf8(list)
            .unwrap()
            .contains("Boarding pass.pdf")
    );
    let file = |id: &str| with(&me, &get(&format!("{base}/file/{id}")));
    let (code, body) = http(&page, &file("o1"), b"").await;
    assert_eq!((code, &body[..]), (200, &b"%PDF-1.7 boarding"[..]));
    assert_eq!(http(&page, &file("nope"), b"").await.0, 404);
    page.unoffer("o1");
    assert_eq!(http(&page, &file("o1"), b"").await.0, 404);
}

#[derive(Default)]
struct Texts(Mutex<Vec<String>>);

impl PageHost for Texts {
    fn receiving(&self, _: &str, _: &str, _: &str, _: u64) {}
    fn progress(&self, _: &str, _: u64) {}
    fn received(&self, _: &str, _: Result<PathBuf, String>) {}
    fn text(&self, _: &str, text: &str) {
        self.0.lock().unwrap().push(text.to_string());
    }
}

fn post(path: &str, len: usize) -> String {
    format!("POST {path} HTTP/1.1\r\nHost: x\r\nContent-Length: {len}\r\nConnection: close\r\n\r\n")
}

#[tokio::test]
async fn text_goes_both_ways_and_stays_small() {
    let inbox = tempfile::tempdir().unwrap();
    let texts = Arc::new(Texts::default());
    let page = PhonePage::start(texts.clone(), inbox.path().to_path_buf(), "Mac".into())
        .await
        .unwrap();
    let base = format!("/p/{}", page.token());

    let me = join(&page, "(Linux; Android 16; K) Mobile").await;
    let phone = page.phones()[0].clone();
    assert_eq!(
        (phone.name.as_str(), phone.kind),
        ("Android phone", "phone")
    );
    let say = |len: usize| with(&me, &post(&format!("{base}/text"), len));

    // Phone to computer.
    let msg = "https://example.com/a?b=1 \u{2713}";
    assert_eq!(http(&page, &say(msg.len()), msg.as_bytes()).await.0, 200);
    assert_eq!(texts.0.lock().unwrap().as_slice(), [msg.to_string()]);

    // Blank, not UTF-8, too long, or without the token or a key: refused.
    assert_eq!(http(&page, &say(3), b"  \n").await.0, 400);
    assert_eq!(http(&page, &say(2), &[0xff, 0xfe]).await.0, 400);
    let big = vec![b'a'; 64 * 1024 + 1];
    let (code, why) = http(&page, &say(big.len()), &big).await;
    assert_eq!(code, 413);
    assert!(String::from_utf8(why).unwrap().contains("64 KB"));
    // (No body: one the server never reads can reset the socket before the reply.)
    assert_eq!(http(&page, &post("/p/wrong/text", 0), b"").await.0, 404);
    assert_eq!(
        http(&page, &post(&format!("{base}/text"), 0), b"").await.0,
        401
    );
    assert_eq!(texts.0.lock().unwrap().len(), 1);

    // Computer to phone: both sides of the chat, and only what's new.
    assert!(page.say(&phone.id, "wifi password: hunter2"));
    assert!(!page.say("nobody", "x"));
    let read = |b: Vec<u8>| serde_json::from_slice::<serde_json::Value>(&b).unwrap();
    let poll = |n: u64| with(&me, &get(&format!("{base}/poll?after={n}")));
    let all = read(http(&page, &poll(0), b"").await.1);
    assert_eq!(all["messages"][0]["from"], "me");
    assert_eq!(all["messages"][1]["text"], "wifi password: hunter2");
    let n = all["messages"][0]["n"].as_u64().unwrap();
    let new = read(http(&page, &poll(n), b"").await.1);
    assert_eq!(new["messages"].as_array().unwrap().len(), 1);
    assert_eq!(new["messages"][0]["from"], "pc");
}

type Seen = (String, String, u32, u32, u64);

#[derive(Default)]
struct Batches(Mutex<Vec<Seen>>);

impl PageHost for Batches {
    fn receiving(&self, _: &str, _: &str, _: &str, _: u64) {}
    fn progress(&self, _: &str, _: u64) {}
    fn received(&self, _: &str, _: Result<PathBuf, String>) {}
    fn batch(&self, id: &str, batch: &str, index: u32, files: u32, bytes: u64) {
        self.0
            .lock()
            .unwrap()
            .push((id.into(), batch.into(), index, files, bytes));
    }
}

#[tokio::test]
async fn files_sent_in_one_selection_say_which_batch_and_how_big_it_is() {
    let inbox = tempfile::tempdir().unwrap();
    let host = Arc::new(Batches::default());
    let page = PhonePage::start(host.clone(), inbox.path().to_path_buf(), "Mac".into())
        .await
        .unwrap();
    let base = format!("/p/{}", page.token());
    let me = join(&page, "(iPhone)").await;
    for (i, name) in ["a.jpg", "b.jpg"].iter().enumerate() {
        let head = format!(
            "POST {base}/upload?name={name}&batch=sel9&i={i}&n=451&bytes=9000 HTTP/1.1\r\nHost: x\r\nContent-Length: 4\r\nConnection: close\r\n\r\n"
        );
        assert_eq!(http(&page, &with(&me, &head), b"data").await.0, 200);
    }
    // No batch parameter: nothing reported, so it's a tile of its own.
    let head = post(&format!("{base}/upload?name=c.jpg"), 4);
    assert_eq!(http(&page, &with(&me, &head), b"data").await.0, 200);
    let got = host.0.lock().unwrap().clone();
    assert_eq!(got.len(), 2);
    assert_eq!(
        (got[1].1.clone(), got[1].2, got[1].3, got[1].4),
        (format!("{}:sel9", page.phones()[0].id), 1, 451, 9000)
    );
}

#[tokio::test]
async fn a_cancelled_selection_refuses_the_files_the_phone_has_not_started() {
    let inbox = tempfile::tempdir().unwrap();
    let host = Arc::new(Batches::default());
    let page = PhonePage::start(host.clone(), inbox.path().to_path_buf(), "Mac".into())
        .await
        .unwrap();
    let base = format!("/p/{}", page.token());
    let me = join(&page, "(iPhone)").await;
    let upload = |name: &str, batch: &str| {
        with(
            &me,
            &format!(
                "POST {base}/upload?name={name}&batch={batch}&i=0&n=3&bytes=12 HTTP/1.1\r\nHost: x\r\nContent-Length: 4\r\nConnection: close\r\n\r\n"
            ),
        )
    };
    assert_eq!(http(&page, &upload("a.jpg", "selA"), b"data").await.0, 200);
    page.cancel(&format!("{}:selA", page.phones()[0].id));
    // The same selection is refused; another selection is not.
    assert_eq!(http(&page, &upload("b.jpg", "selA"), b"data").await.0, 409);
    assert_eq!(http(&page, &upload("c.jpg", "selB"), b"data").await.0, 200);
    // Another phone with the same selection name isn't stopped by it.
    let other = join(&page, "(iPad)").await;
    let head = upload("d.jpg", "selA").replace(me.trim_end(), other.trim_end());
    assert_eq!(http(&page, &head, b"data").await.0, 200);
    assert_eq!(host.0.lock().unwrap().len(), 3);
}

fn name_of(page: &PhonePage, i: usize) -> String {
    page.phones()[i].name.clone()
}

#[tokio::test]
async fn every_phone_is_its_own_and_sees_nobody_elses_chat_or_files() {
    let inbox = tempfile::tempdir().unwrap();
    let page = PhonePage::start(
        Arc::new(Log::default()),
        inbox.path().to_path_buf(),
        "Mac".into(),
    )
    .await
    .unwrap();
    let base = format!("/p/{}", page.token());
    let one = join(&page, "(iPhone)").await;
    let two = join(&page, "(iPhone)").await;
    assert_ne!(one, two);
    assert_eq!(
        (name_of(&page, 0), name_of(&page, 1)),
        ("iPhone".into(), "iPhone 2".into())
    );
    let ids: Vec<String> = page.phones().into_iter().map(|p| p.id).collect();

    // Joining again with its key is the same phone.
    let body = "{}";
    let again = with(&one, &post(&format!("{base}/join"), body.len()));
    let reply = raw(&page, &again, body.as_bytes()).await;
    assert!(reply.starts_with("HTTP/1.1 200") && !reply.contains("set-cookie"));
    assert_eq!(page.phones().len(), 2);

    // Its name, from the phone; the computer's name wins.
    let set = |name: &str| {
        let body = serde_json::json!({ "name": name }).to_string();
        (
            with(&two, &post(&format!("{base}/name"), body.len())),
            body.into_bytes(),
        )
    };
    let (h, b) = set("Arsh");
    let (code, got) = http(&page, &h, &b).await;
    assert_eq!(code, 200);
    assert!(String::from_utf8(got).unwrap().contains("Arsh's iPhone"));
    assert_eq!(page.rename(&ids[1], "Door").as_deref(), Some("Door"));
    let (h, b) = set("Again");
    http(&page, &h, &b).await;
    assert_eq!(name_of(&page, 1), "Door");
    let big = vec![b' '; 5000];
    let h = with(&two, &post(&format!("{base}/name"), big.len()));
    assert_eq!(http(&page, &h, &big).await.0, 413);
    let h = with(&two, &post(&format!("{base}/name"), 4));
    assert_eq!(http(&page, &h, b"oops").await.0, 400);

    // A message and a file for the first stay with the first.
    page.say(&ids[0], "only for one");
    let f = inbox.path().join("secret.txt");
    std::fs::write(&f, b"secret").unwrap();
    page.offer(
        &ids[0],
        Offer {
            id: "o9".into(),
            path: f,
            name: "secret.txt".into(),
            size: 6,
        },
    );
    let poll = get(&format!("{base}/poll"));
    let theirs = http(&page, &with(&two, &poll), b"").await.1;
    let theirs = String::from_utf8(theirs).unwrap();
    assert!(!theirs.contains("only for one") && !theirs.contains("secret.txt"));
    let file = get(&format!("{base}/file/o9"));
    assert_eq!(http(&page, &with(&two, &file), b"").await.0, 404);
    assert_eq!(http(&page, &file, b"").await.0, 401);
    assert_eq!(http(&page, &with(&one, &file), b"").await.0, 200);
}

#[tokio::test]
async fn removing_a_phone_ends_its_key_and_its_link_but_not_the_others() {
    let inbox = tempfile::tempdir().unwrap();
    let page = PhonePage::start(
        Arc::new(Log::default()),
        inbox.path().to_path_buf(),
        "Mac".into(),
    )
    .await
    .unwrap();
    let old = format!("/p/{}", page.token());
    let one = join(&page, "(iPhone)").await;
    let two = join(&page, "(iPad)").await;
    let ids: Vec<String> = page.phones().into_iter().map(|p| p.id).collect();
    assert!(page.remove(&ids[0]));
    assert!(!page.remove(&ids[0]));
    let new = format!("/p/{}", page.token());
    assert_ne!(old, new, "the link changes");

    let poll = get(&format!("{old}/poll"));
    // The removed phone is told so; without its cookie, the old link is over too.
    assert_eq!(http(&page, &with(&one, &poll), b"").await.0, 410);
    assert_eq!(http(&page, &with(&one, &get(&old)), b"").await.0, 410);
    assert_eq!(http(&page, &poll, b"").await.0, 404);
    assert_eq!(http(&page, &get(&old), b"").await.0, 404);
    let rejoin = post(&format!("{old}/join"), 2);
    assert_eq!(http(&page, &rejoin, b"{}").await.0, 404);
    assert_eq!(http(&page, &with(&one, &rejoin), b"{}").await.0, 410);
    // The other phone stays on the link it came by.
    assert_eq!(http(&page, &with(&two, &poll), b"").await.0, 200);
    assert_eq!(http(&page, &with(&two, &get(&old)), b"").await.0, 200);
    // The new code lets the removed person back in, as someone new.
    join(&page, "(iPhone)").await;
    assert_eq!(page.phones().len(), 2);
    assert!(!page.phones().iter().any(|p| p.id == ids[0]));
}

#[tokio::test]
async fn removing_a_phone_stops_what_it_is_sending() {
    let inbox = tempfile::tempdir().unwrap();
    let log = Arc::new(Log::default());
    let page = PhonePage::start(log.clone(), inbox.path().to_path_buf(), "Mac".into())
        .await
        .unwrap();
    let me = join(&page, "(iPhone)").await;
    let id = page.phones()[0].id.clone();
    let head = with(
        &me,
        &post(&format!("/p/{}/upload?name=big.bin", page.token()), 4 << 20),
    );
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", page.addr.port()))
        .await
        .unwrap();
    s.write_all(head.as_bytes()).await.unwrap();
    s.write_all(&vec![1u8; 1 << 20]).await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    page.remove(&id);
    let _ = s.write_all(&vec![1u8; 1 << 20]).await;
    for _ in 0..100 {
        if !log.0.lock().unwrap().is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(
        log.0.lock().unwrap().as_slice(),
        [Err("cancelled".to_string())]
    );
    assert_eq!(std::fs::read_dir(inbox.path()).unwrap().count(), 0);
}

#[tokio::test]
async fn a_connection_left_open_gets_nothing_after_the_page_is_turned_off() {
    let inbox = tempfile::tempdir().unwrap();
    let page = PhonePage::start(
        Arc::new(Log::default()),
        inbox.path().to_path_buf(),
        "Mac".into(),
    )
    .await
    .unwrap();
    let me = join(&page, "(iPhone)").await;
    let path = format!("/p/{}/poll", page.token());
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", page.addr.port()))
        .await
        .unwrap();
    let keep = format!("GET {path} HTTP/1.1\r\nHost: x\r\n{me}\r\n");
    s.write_all(keep.as_bytes()).await.unwrap();
    // The whole first reply, however many pieces it comes in.
    let mut first = vec![];
    loop {
        let mut buf = [0u8; 4096];
        let n = tokio::time::timeout(std::time::Duration::from_secs(10), s.read(&mut buf))
            .await
            .unwrap()
            .unwrap();
        assert!(n > 0, "closed before the whole reply");
        first.extend_from_slice(&buf[..n]);
        let text = String::from_utf8_lossy(&first).into_owned();
        if let Some((head, body)) = text.split_once("\r\n\r\n") {
            let len: usize = head
                .lines()
                .find_map(|l| l.strip_prefix("content-length: "))
                .unwrap()
                .parse()
                .unwrap();
            if body.len() >= len {
                break;
            }
        }
    }
    assert!(first.starts_with(b"HTTP/1.1 200"));
    drop(page);
    s.write_all(with(&me, &get(&path)).as_bytes())
        .await
        .unwrap();
    let mut out = vec![];
    s.read_to_end(&mut out).await.unwrap();
    assert!(out.starts_with(b"HTTP/1.1 404"), "{:?}", out.get(..20));
}

#[derive(Default)]
struct Saved(Mutex<Vec<String>>);

impl PageHost for Saved {
    fn receiving(&self, _: &str, _: &str, _: &str, _: u64) {}
    fn progress(&self, _: &str, _: u64) {}
    fn received(&self, _: &str, _: Result<PathBuf, String>) {}
    fn saved(&self, offer: &str) {
        self.0.lock().unwrap().push(offer.to_string());
    }
}

#[tokio::test]
async fn the_computer_hears_when_a_phone_saved_a_file_even_an_empty_one() {
    let inbox = tempfile::tempdir().unwrap();
    let host = Arc::new(Saved::default());
    let page = PhonePage::start(host.clone(), inbox.path().to_path_buf(), "Mac".into())
        .await
        .unwrap();
    let me = join(&page, "(iPhone)").await;
    let id = page.phones()[0].id.clone();
    for (name, size) in [("big", 600_000usize), ("empty", 0)] {
        let path = inbox.path().join(name);
        std::fs::write(&path, vec![7u8; size]).unwrap();
        page.offer(
            &id,
            Offer {
                id: name.into(),
                path,
                name: name.into(),
                size: size as u64,
            },
        );
        let file = get(&format!("/p/{}/file/{name}", page.token()));
        let (code, body) = http(&page, &with(&me, &file), b"").await;
        assert_eq!((code, body.len()), (200, size));
    }
    assert_eq!(host.0.lock().unwrap().as_slice(), ["big", "empty"]);
}

#[tokio::test]
async fn a_small_file_that_ends_after_the_phone_was_removed_is_not_saved() {
    for stop in [false, true] {
        let inbox = tempfile::tempdir().unwrap();
        let log = Arc::new(Log::default());
        let page = PhonePage::start(log.clone(), inbox.path().to_path_buf(), "Mac".into())
            .await
            .unwrap();
        let me = join(&page, "(iPhone)").await;
        let id = page.phones()[0].id.clone();
        let head = post(&format!("/p/{}/upload?name=small.txt", page.token()), 2000);
        let mut s = tokio::net::TcpStream::connect(("127.0.0.1", page.addr.port()))
            .await
            .unwrap();
        s.write_all(with(&me, &head).as_bytes()).await.unwrap();
        s.write_all(&[1u8; 1000]).await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        if stop {
            drop(page);
        } else {
            page.remove(&id);
        }
        s.write_all(&[1u8; 1000]).await.unwrap();
        let mut out = vec![];
        s.read_to_end(&mut out).await.unwrap();
        assert!(out.starts_with(b"HTTP/1.1 410"), "{:?}", out.get(..30));
        assert_eq!(
            log.0.lock().unwrap().as_slice(),
            [Err("cancelled".to_string())]
        );
        assert_eq!(std::fs::read_dir(inbox.path()).unwrap().count(), 0);
    }
}

#[tokio::test]
async fn a_download_stops_when_the_phone_is_removed_the_file_taken_back_or_the_page_off() {
    for how in ["remove", "unoffer", "off"] {
        let inbox = tempfile::tempdir().unwrap();
        let host = Arc::new(Saved::default());
        let page = PhonePage::start(host.clone(), inbox.path().to_path_buf(), "Mac".into())
            .await
            .unwrap();
        let me = join(&page, "(iPhone)").await;
        let id = page.phones()[0].id.clone();
        let path = inbox.path().join("big");
        let size = 64usize << 20;
        std::fs::File::create(&path)
            .unwrap()
            .set_len(size as u64)
            .unwrap();
        page.offer(
            &id,
            Offer {
                id: "o".into(),
                path,
                name: "big".into(),
                size: size as u64,
            },
        );
        let mut s = tokio::net::TcpStream::connect(("127.0.0.1", page.addr.port()))
            .await
            .unwrap();
        let file = get(&format!("/p/{}/file/o", page.token()));
        s.write_all(with(&me, &file).as_bytes()).await.unwrap();
        let mut first = vec![0u8; 1 << 16];
        s.read_exact(&mut first).await.unwrap();
        match how {
            "remove" => assert!(page.remove(&id)),
            "unoffer" => page.unoffer("o"),
            _ => drop(page),
        }
        let mut rest = vec![];
        let _ = s.read_to_end(&mut rest).await;
        assert!(
            first.len() + rest.len() < size,
            "{how}: the whole file came"
        );
        assert!(host.0.lock().unwrap().is_empty(), "{how}");
    }
}

#[tokio::test]
async fn offered_files_can_be_looked_at_when_a_browser_shows_them() {
    let inbox = tempfile::tempdir().unwrap();
    let host = Arc::new(Saved::default());
    let page = PhonePage::start(host.clone(), inbox.path().to_path_buf(), "Mac".into())
        .await
        .unwrap();
    let me = join(&page, "(iPhone)").await;
    let other = join(&page, "(iPad)").await;
    let id = page.phones()[0].id.clone();
    let names = [
        "a.JPG", "m.mov", "d.pdf", "t.txt", "x.html", "x.svg", "x.exe",
    ];
    for name in names {
        let path = inbox.path().join(name);
        std::fs::write(&path, b"0123456789").unwrap();
        page.offer(
            &id,
            Offer {
                id: name.into(),
                path,
                name: name.into(),
                size: 10,
            },
        );
    }
    let view = |name: &str| get(&format!("/p/{}/view/{name}", page.token()));
    for (name, kind) in [
        ("a.JPG", "image/jpeg"),
        ("d.pdf", "application/pdf"),
        ("t.txt", "text/plain"),
    ] {
        let reply = raw(&page, &with(&me, &view(name)), b"").await;
        assert!(reply.starts_with("HTTP/1.1 200"), "{reply}");
        assert!(reply.contains(&format!("content-type: {kind}")));
        assert!(reply.contains("nosniff") && reply.contains("content-disposition: inline"));
        assert_eq!(reply.contains("sandbox"), name != "d.pdf");
        assert!(reply.ends_with("0123456789"));
    }
    // Nothing that could run in the page's place.
    for name in ["x.html", "x.svg", "x.exe"] {
        assert_eq!(http(&page, &with(&me, &view(name)), b"").await.0, 415);
    }
    // A player's pieces.
    let ask = |r: &str| {
        with(&me, &view("m.mov")).replacen("Host: x\r\n", &format!("Host: x\r\nRange: {r}\r\n"), 1)
    };
    let reply = raw(&page, &ask("bytes=2-4"), b"").await;
    assert!(reply.starts_with("HTTP/1.1 206") && reply.contains("bytes 2-4/10"));
    assert!(reply.ends_with("\r\n\r\n234"), "{reply}");
    let reply = raw(&page, &ask("bytes=-3"), b"").await;
    assert!(reply.ends_with("\r\n\r\n789"), "{reply}");
    let reply = raw(&page, &ask("bytes=50-"), b"").await;
    assert!(reply.starts_with("HTTP/1.1 416") && reply.contains("bytes */10"));
    // Only its own phone's, and looking isn't saving.
    assert_eq!(http(&page, &with(&other, &view("a.JPG")), b"").await.0, 404);
    assert_eq!(http(&page, &view("a.JPG"), b"").await.0, 401);
    assert!(host.0.lock().unwrap().is_empty());
}

#[tokio::test]
async fn the_page_lists_what_the_phone_sent() {
    let inbox = tempfile::tempdir().unwrap();
    let page = PhonePage::start(
        Arc::new(Log::default()),
        inbox.path().to_path_buf(),
        "Mac".into(),
    )
    .await
    .unwrap();
    let me = join(&page, "(iPhone)").await;
    let two = join(&page, "(iPhone)").await;
    std::fs::write(inbox.path().join("a.jpg"), b"old").unwrap();
    let up = post(&format!("/p/{}/upload?name=a.jpg", page.token()), 4);
    let (code, said) = http(&page, &with(&me, &up), b"data").await;
    let said: serde_json::Value = serde_json::from_slice(&said).unwrap();
    assert_eq!((code, &said["name"]), (200, &"a (2).jpg".into()));
    let poll = get(&format!("/p/{}/poll", page.token()));
    let read = |b: Vec<u8>| serde_json::from_slice::<serde_json::Value>(&b).unwrap();
    let mine = read(http(&page, &with(&me, &poll), b"").await.1);
    assert_eq!(mine["sent"][0]["id"], said["id"]);
    let theirs = read(http(&page, &with(&two, &poll), b"").await.1);
    assert!(theirs["sent"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn a_message_that_ends_after_the_page_was_turned_off_is_not_taken() {
    let inbox = tempfile::tempdir().unwrap();
    let texts = Arc::new(Texts::default());
    let page = PhonePage::start(texts.clone(), inbox.path().to_path_buf(), "Mac".into())
        .await
        .unwrap();
    let me = join(&page, "(iPhone)").await;
    let port = page.addr.port();
    let mut open = vec![];
    for (path, who) in [("text", true), ("name", true), ("join", false)] {
        let head = post(&format!("/p/{}/{path}", page.token()), 2);
        let head = if who { with(&me, &head) } else { head };
        let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        s.write_all(head.as_bytes()).await.unwrap();
        s.write_all(b"{").await.unwrap();
        open.push(s);
    }
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    drop(page);
    for mut s in open {
        s.write_all(b"}").await.unwrap();
        let mut out = vec![];
        s.read_to_end(&mut out).await.unwrap();
        assert!(out.starts_with(b"HTTP/1.1 404"), "{:?}", out.get(..20));
    }
    assert!(texts.0.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_message_sent_again_is_heard_once() {
    let inbox = tempfile::tempdir().unwrap();
    let texts = Arc::new(Texts::default());
    let page = PhonePage::start(texts.clone(), inbox.path().to_path_buf(), "Mac".into())
        .await
        .unwrap();
    let me = join(&page, "(iPhone)").await;
    let say = |id: &str| with(&me, &post(&format!("/p/{}/text?id={id}", page.token()), 2));
    let (_, a) = http(&page, &say("m1"), b"hi").await;
    let (code, b) = http(&page, &say("m1"), b"hi").await;
    assert_eq!((code, &a), (200, &b));
    http(&page, &say("m2"), b"hi").await;
    assert_eq!(texts.0.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn a_name_that_ends_after_the_phone_was_removed_is_refused() {
    let inbox = tempfile::tempdir().unwrap();
    let page = PhonePage::start(
        Arc::new(Log::default()),
        inbox.path().to_path_buf(),
        "Mac".into(),
    )
    .await
    .unwrap();
    let me = join(&page, "(iPhone)").await;
    let id = page.phones()[0].id.clone();
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", page.addr.port()))
        .await
        .unwrap();
    let head = with(&me, &post(&format!("/p/{}/name", page.token()), 2));
    s.write_all(head.as_bytes()).await.unwrap();
    s.write_all(b"{").await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    page.remove(&id);
    s.write_all(b"}").await.unwrap();
    let mut out = vec![];
    s.read_to_end(&mut out).await.unwrap();
    assert!(out.starts_with(b"HTTP/1.1 410"), "{:?}", out.get(..20));
}

#[tokio::test]
async fn looking_shows_what_was_offered_not_what_the_file_became() {
    let inbox = tempfile::tempdir().unwrap();
    let page = PhonePage::start(
        Arc::new(Log::default()),
        inbox.path().to_path_buf(),
        "Mac".into(),
    )
    .await
    .unwrap();
    let me = join(&page, "(iPhone)").await;
    let id = page.phones()[0].id.clone();
    let path = inbox.path().join("log.txt");
    std::fs::write(&path, b"12345").unwrap();
    let offer = Offer {
        id: "o".into(),
        path: path.clone(),
        name: "log.txt".into(),
        size: 5,
    };
    page.offer(&id, offer);
    let view = with(&me, &get(&format!("/p/{}/view/o", page.token())));
    std::fs::write(&path, b"12345 and more").unwrap();
    assert_eq!(http(&page, &view, b"").await, (200, b"12345".to_vec()));
    std::fs::write(&path, b"1").unwrap();
    assert_eq!(http(&page, &view, b"").await.0, 410);
}

#[derive(Default)]
struct CancelAtTheEnd(Mutex<Option<Arc<PhonePage>>>, Log);

impl PageHost for CancelAtTheEnd {
    fn receiving(&self, _: &str, _: &str, _: &str, _: u64) {}
    fn progress(&self, _: &str, _: u64) {}
    fn received(&self, id: &str, r: Result<PathBuf, String>) {
        self.1.received(id, r);
    }
    fn batch(&self, _: &str, batch: &str, _: u32, _: u32, _: u64) {
        // As late as a cancel can come without a frame left to notice it.
        if let Some(page) = self.0.lock().unwrap().as_ref() {
            page.cancel(batch);
        }
    }
}

#[tokio::test]
async fn a_selection_cancelled_while_its_file_is_written_saves_nothing() {
    let inbox = tempfile::tempdir().unwrap();
    let host = Arc::new(CancelAtTheEnd::default());
    let page = Arc::new(
        PhonePage::start(host.clone(), inbox.path().to_path_buf(), "Mac".into())
            .await
            .unwrap(),
    );
    *host.0.lock().unwrap() = Some(page.clone());
    let me = join(&page, "(iPhone)").await;
    let up = post(
        &format!(
            "/p/{}/upload?name=a.jpg&batch=b&i=0&n=1&bytes=4",
            page.token()
        ),
        4,
    );
    assert_eq!(http(&page, &with(&me, &up), b"data").await.0, 400);
    assert_eq!(std::fs::read_dir(inbox.path()).unwrap().count(), 0);
    host.0.lock().unwrap().take();
}

#[tokio::test]
async fn a_file_sent_again_after_its_answer_got_lost_is_saved_once() {
    let inbox = tempfile::tempdir().unwrap();
    let log = Arc::new(Log::default());
    let page = PhonePage::start(log.clone(), inbox.path().to_path_buf(), "Mac".into())
        .await
        .unwrap();
    let me = join(&page, "(iPhone)").await;
    let other = join(&page, "(iPad)").await;
    let up = |a: &str| post(&format!("/p/{}/upload?name=a.txt&as={a}", page.token()), 4);
    let first = http(&page, &with(&me, &up("k1")), b"data").await;
    assert_eq!(first.0, 200);
    assert_eq!(http(&page, &with(&me, &up("k1")), b"data").await, first);
    let saved = || std::fs::read_dir(inbox.path()).unwrap().count();
    assert_eq!((saved(), log.0.lock().unwrap().len()), (1, 1));
    // Another file, and another phone's with the same id, are their own.
    assert_eq!(http(&page, &with(&me, &up("k2")), b"data").await.0, 200);
    assert_eq!(http(&page, &with(&other, &up("k1")), b"data").await.0, 200);
    assert_eq!(saved(), 3);
}

#[tokio::test]
async fn the_same_file_arriving_twice_at_once_is_saved_once() {
    let inbox = tempfile::tempdir().unwrap();
    let page = PhonePage::start(
        Arc::new(Log::default()),
        inbox.path().to_path_buf(),
        "Mac".into(),
    )
    .await
    .unwrap();
    let me = join(&page, "(iPhone)").await;
    let head = with(
        &me,
        &post(&format!("/p/{}/upload?name=a.txt&as=k", page.token()), 4),
    );
    // Both are past the first look before either has all of its bytes.
    let mut open = vec![];
    for _ in 0..2 {
        let mut s = tokio::net::TcpStream::connect(("127.0.0.1", page.addr.port()))
            .await
            .unwrap();
        s.write_all(head.as_bytes()).await.unwrap();
        s.write_all(b"da").await.unwrap();
        open.push(s);
    }
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    for s in &mut open {
        s.write_all(b"ta").await.unwrap();
    }
    for s in &mut open {
        let mut out = String::new();
        s.read_to_string(&mut out).await.unwrap();
        assert!(out.starts_with("HTTP/1.1 200"), "{out}");
    }
    assert_eq!(std::fs::read_dir(inbox.path()).unwrap().count(), 1);
}
