//! Serves the phone page for a manual or browser check:
//! `cargo run -p fuselane-nearby --example phone_page -- <inbox folder> [file to offer]`
//! Prints the link; files sent from the page land in the inbox folder. Every
//! phone that joins is offered the file and gets a message. Lines typed here:
//! `say <text>` (to every phone), `remove` (the first phone).

#![allow(clippy::unwrap_used, clippy::expect_used)] // a developer tool

use std::io::BufRead;
use std::path::PathBuf;
use std::sync::Arc;

use fuselane_nearby::web::{Offer, PageHost, PhonePage};

struct Print;

impl PageHost for Print {
    fn phones(&self) {
        println!("phones changed");
    }
    fn receiving(&self, phone: &str, _: &str, name: &str, size: u64) {
        println!("receiving {name} ({size} bytes) from {phone}");
    }
    fn progress(&self, _: &str, _: u64) {}
    fn received(&self, _: &str, r: Result<PathBuf, String>) {
        println!("received {r:?}");
    }
    fn text(&self, phone: &str, text: &str) {
        println!("text from {phone}: {text}");
    }
    fn saved(&self, offer: &str) {
        println!("saved {offer}");
    }
}

#[tokio::main]
async fn main() {
    let mut args = std::env::args().skip(1);
    let inbox = PathBuf::from(args.next().expect("an inbox folder"));
    let page = PhonePage::start(Arc::new(Print), inbox, "Fuselane test".into())
        .await
        .unwrap();
    let file = args.next().map(PathBuf::from);
    println!("{}", page.url(std::net::Ipv4Addr::LOCALHOST));
    let (tx, mut lines) = tokio::sync::mpsc::unbounded_channel();
    std::thread::spawn(move || {
        for l in std::io::stdin().lock().lines().map_while(Result::ok) {
            let _ = tx.send(l);
        }
    });
    let mut known: Vec<String> = vec![];
    let mut tick = tokio::time::interval(std::time::Duration::from_millis(300));
    loop {
        tokio::select! {
            _ = tick.tick() => {}
            Some(l) = lines.recv() => {
                if let Some(text) = l.strip_prefix("say ") {
                    for p in page.phones() {
                        page.say(&p.id, text);
                    }
                } else if l == "remove" && let Some(p) = page.phones().first() {
                    page.remove(&p.id);
                    println!("{}", page.url(std::net::Ipv4Addr::LOCALHOST));
                }
            }
            _ = tokio::signal::ctrl_c() => return,
        }
        for p in page.phones() {
            if known.contains(&p.id) {
                continue;
            }
            println!("{} joined", p.name);
            page.say(&p.id, "Hello from the computer");
            if let Some(path) = &file {
                match (std::fs::metadata(path), path.file_name()) {
                    (Ok(meta), Some(name)) => {
                        page.offer(
                            &p.id,
                            Offer {
                                id: format!("o-{}", p.id),
                                path: path.clone(),
                                name: name.to_string_lossy().into_owned(),
                                size: meta.len(),
                            },
                        );
                    }
                    _ => eprintln!("{} can't be offered", path.display()),
                }
            }
            known.push(p.id);
        }
    }
}
