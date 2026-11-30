//! Files that went over Nearby, seen from the window: which ones "View" may hand
//! to their app, and small pictures of photos and videos.
//!
//! A file may come from anyone who scanned the code, so one click must never run
//! it: only kinds that are looked at are opened, everything else is shown in its
//! folder. Pictures are read by a row's id (never by a path) and only for photos
//! and videos.

use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

/// The most of a photo read for its picture, and of a video in one answer.
const MAX_IMAGE: u64 = 40 << 20;
const MAX_PIECE: u64 = 4 << 20;

fn ext(name: &str) -> String {
    Path::new(name)
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default()
}

/// Whether "View" may open it with its default app.
pub fn viewable(name: &str) -> bool {
    matches!(
        ext(name).as_str(),
        "jpg"
            | "jpeg"
            | "png"
            | "gif"
            | "webp"
            | "heic"
            | "heif"
            | "avif"
            | "bmp"
            | "tif"
            | "tiff"
            | "mp4"
            | "m4v"
            | "mov"
            | "mkv"
            | "webm"
            | "avi"
            | "mp3"
            | "m4a"
            | "aac"
            | "wav"
            | "flac"
            | "ogg"
            | "opus"
            | "pdf"
            | "txt"
            | "md"
            | "csv"
            | "log"
            | "rtf"
            | "docx"
            | "xlsx"
            | "pptx"
            | "odt"
            | "ods"
            | "odp"
            | "pages"
            | "numbers"
            | "key"
            | "epub"
            | "zip"
    )
}

/// The type of a photo or video a picture can be made of.
pub fn media_type(name: &str) -> Option<&'static str> {
    Some(match ext(name).as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "heic" | "heif" => "image/heic",
        "avif" => "image/avif",
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        _ => return None,
    })
}

/// An answer to the window.
pub struct Answer {
    pub status: u16,
    pub headers: Vec<(&'static str, String)>,
    pub body: Vec<u8>,
}

/// No such row.
pub fn not_found() -> Answer {
    no(404)
}

fn no(status: u16) -> Answer {
    Answer {
        status,
        headers: vec![],
        body: vec![],
    }
}

/// The bytes a `Range` header asks for: first and last, of `size`.
fn range(header: &str, size: u64) -> Option<(u64, u64)> {
    let (a, b) = header.strip_prefix("bytes=")?.split_once('-')?;
    let (first, last) = match (a.trim(), b.trim()) {
        ("", n) => (size.saturating_sub(n.parse().ok()?), size.checked_sub(1)?),
        (n, "") => (n.parse().ok()?, size.checked_sub(1)?),
        (a, b) => (
            a.parse().ok()?,
            b.parse::<u64>().ok()?.min(size.checked_sub(1)?),
        ),
    };
    (first <= last && first < size).then_some((first, last))
}

/// A photo or a piece of a video.
pub fn serve(path: &Path, range_header: Option<&str>) -> Answer {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let Some(kind) = media_type(&name) else {
        return no(415);
    };
    let Ok(mut f) = std::fs::File::open(path) else {
        return no(404);
    };
    let Ok(meta) = f.metadata() else {
        return no(404);
    };
    if !meta.is_file() {
        return no(404);
    }
    let size = meta.len();
    let mut headers = vec![
        ("content-type", kind.to_string()),
        ("accept-ranges", "bytes".into()),
        ("cache-control", "no-store".into()),
        ("x-content-type-options", "nosniff".into()),
        // Its pixels are read to make the small picture.
        ("access-control-allow-origin", "*".into()),
    ];
    let (status, first, len) = match range_header {
        Some(h) => {
            let Some((first, last)) = range(h, size) else {
                return no(416);
            };
            let last = last.min(first + MAX_PIECE - 1);
            headers.push(("content-range", format!("bytes {first}-{last}/{size}")));
            (206, first, last - first + 1)
        }
        None if kind.starts_with("image/") && size <= MAX_IMAGE => (200, 0, size),
        None if kind.starts_with("image/") => return no(413),
        // A player that asks for a whole video gets its start.
        None => {
            let len = size.min(MAX_PIECE);
            headers.push((
                "content-range",
                format!("bytes 0-{}/{size}", len.saturating_sub(1)),
            ));
            (206, 0, len)
        }
    };
    let mut body = Vec::new();
    if f.seek(SeekFrom::Start(first)).is_err() || f.take(len).read_to_end(&mut body).is_err() {
        return no(500);
    }
    // It got shorter since: no less than was said.
    if body.len() as u64 != len {
        return no(500);
    }
    Answer {
        status,
        headers,
        body,
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]
    use super::*;

    #[test]
    fn only_things_to_look_at_are_opened() {
        for ok in ["a.JPG", "b.mov", "c.pdf", "d.docx", "e.zip", "notes.txt"] {
            assert!(viewable(ok), "{ok}");
        }
        for no in [
            "a.exe",
            "a.app",
            "a.command",
            "a.sh",
            "a.bat",
            "a.scr",
            "a.lnk",
            "a.desktop",
            "a.html",
            "a.svg",
            "a.js",
            "a.docm",
            "a.dmg",
            "a.pkg",
            "a.msi",
            "a.url",
            "a.webloc",
            "a.terminal",
            "a.workflow",
            "noext",
            "a.pdf.exe",
            "",
            ".pdf",
        ] {
            assert!(!viewable(no), "{no}");
        }
    }

    #[test]
    fn ranges_are_read_as_players_ask() {
        assert_eq!(range("bytes=0-", 10), Some((0, 9)));
        assert_eq!(range("bytes=2-4", 10), Some((2, 4)));
        assert_eq!(range("bytes=2-99", 10), Some((2, 9)));
        assert_eq!(range("bytes=-3", 10), Some((7, 9)));
        for bad in [
            "bytes=10-",
            "bytes=5-2",
            "x",
            "bytes=",
            "bytes=a-b",
            "bytes=-",
        ] {
            assert_eq!(range(bad, 10), None, "{bad}");
        }
        assert_eq!(range("bytes=0-", 0), None);
    }

    #[test]
    fn photos_come_whole_videos_in_pieces_and_nothing_else_comes() {
        let d = tempfile::tempdir().unwrap();
        let file = |name: &str, n: usize| {
            let p = d.path().join(name);
            std::fs::write(&p, vec![7u8; n]).unwrap();
            p
        };
        let a = serve(&file("a.jpg", 1000), None);
        assert_eq!((a.status, a.body.len()), (200, 1000));
        let v = file("v.mp4", (MAX_PIECE + 10) as usize);
        let a = serve(&v, None);
        assert_eq!((a.status, a.body.len() as u64), (206, MAX_PIECE));
        let a = serve(&v, Some("bytes=5-9"));
        assert_eq!((a.status, a.body.len()), (206, 5));
        assert!(
            a.headers
                .iter()
                .any(|h| h.1 == format!("bytes 5-9/{}", MAX_PIECE + 10))
        );
        assert_eq!(serve(&v, Some("bytes=99999999-")).status, 416);
        assert_eq!(serve(&file("a.txt", 5), None).status, 415);
        assert_eq!(serve(&file("a.svg", 5), None).status, 415);
        assert_eq!(serve(&d.path().join("gone.png"), None).status, 404);
        std::fs::create_dir(d.path().join("dir.png")).unwrap();
        assert_eq!(serve(&d.path().join("dir.png"), None).status, 404);
    }
}
