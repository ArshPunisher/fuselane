//! Whether this process runs from an MSIX package (the Microsoft Store copy,
//! `packaging/msix`). It lives here, in a crate `fuselane-core` already builds on
//! and that already has `windows-sys`, because the answer decides where the
//! data folder is (`fuselane_core::home`): a package sees an existing
//! `%APPDATA%\Fuselane` of the installer's copy and edits its files in place
//! while keeping the files it creates (lock, write-ahead log) in its own private
//! folder, so the two copies must never share a folder name.
//!
//! Always false off Windows. The answer is read once; a process doesn't change
//! package.

use std::sync::OnceLock;

/// What `GetCurrentPackageFullName` told us.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Detection {
    /// The process has a package identity.
    pub packaged: bool,
    /// Windows answered something other than "package" or "no package": the copy
    /// is then treated as installed (not packaged), so this is kept to be logged.
    pub unexpected: Option<u32>,
}

/// Reads a `GetCurrentPackageFullName` answer asked with no buffer: Windows says
/// `ERROR_INSUFFICIENT_BUFFER` (122) when there is a package name to give,
/// `APPMODEL_ERROR_NO_PACKAGE` (15700) when the process has no package, and
/// success (0) can't happen with an empty buffer but would mean the same as 122.
/// Anything else fails open (not packaged) and is reported in `unexpected`.
pub fn detection_from(code: u32) -> Detection {
    const ERROR_SUCCESS: u32 = 0;
    const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
    const APPMODEL_ERROR_NO_PACKAGE: u32 = 15700;
    match code {
        ERROR_SUCCESS | ERROR_INSUFFICIENT_BUFFER => Detection {
            packaged: true,
            unexpected: None,
        },
        APPMODEL_ERROR_NO_PACKAGE => Detection {
            packaged: false,
            unexpected: None,
        },
        other => Detection {
            packaged: false,
            unexpected: Some(other),
        },
    }
}

/// The real answer for this process, read once.
pub fn detection() -> Detection {
    static DETECTED: OnceLock<Detection> = OnceLock::new();
    *DETECTED.get_or_init(read)
}

/// True when this process runs from an MSIX package.
pub fn active() -> bool {
    detection().packaged
}

/// The unexpected answer Windows gave, if it did (see [`Detection::unexpected`]).
pub fn unexpected_code() -> Option<u32> {
    detection().unexpected
}

#[cfg(windows)]
fn read() -> Detection {
    use windows_sys::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;
    let mut len = 0u32;
    // SAFETY: a zero length with a null buffer is the documented way to ask only
    // for the needed size; nothing is written through the null pointer.
    let code = unsafe { GetCurrentPackageFullName(&mut len, std::ptr::null_mut()) };
    detection_from(code)
}

#[cfg(not(windows))]
fn read() -> Detection {
    Detection {
        packaged: false,
        unexpected: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_two_package_answers_count_as_packaged() {
        for code in [0, 122] {
            assert_eq!(
                detection_from(code),
                Detection {
                    packaged: true,
                    unexpected: None
                }
            );
        }
    }

    #[test]
    fn no_package_is_a_normal_answer_not_a_surprise() {
        assert_eq!(
            detection_from(15700),
            Detection {
                packaged: false,
                unexpected: None
            }
        );
    }

    #[test]
    fn any_other_answer_fails_open_but_keeps_its_number() {
        for code in [5, 87, 1, u32::MAX] {
            assert_eq!(
                detection_from(code),
                Detection {
                    packaged: false,
                    unexpected: Some(code)
                }
            );
        }
    }

    #[test]
    fn a_plain_build_is_not_packaged() {
        // Tests run from cargo's target folder, never from an MSIX package.
        assert!(!active());
        assert_eq!(unexpected_code(), None);
    }
}
