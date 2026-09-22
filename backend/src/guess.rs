//! Lightweight, dependency-free filename metadata heuristics.
//!
//! These are intentionally best-effort. They parse release-style names
//! (`The.Matrix.1999.1080p.BluRay.x264`) into a title / year / resolution and
//! episode names (`Show.Name.S01E02`) into a season / episode pair. Anything
//! that cannot be inferred is left `None` rather than guessed incorrectly.

use std::path::Path;

pub fn file_stem(path: &Path) -> String {
    path.file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Extract a 4-digit year, preferring a parenthesised `(1999)` form.
pub fn extract_year(name: &str) -> Option<i64> {
    if let Some(start) = name.find('(') {
        let rest = &name[start + 1..];
        if let Some(end) = rest.find(')') {
            let inner = rest[..end].trim();
            if inner.len() == 4 {
                if let Ok(y) = inner.parse::<i64>() {
                    if (1900..=2100).contains(&y) {
                        return Some(y);
                    }
                }
            }
        }
    }

    let bytes = name.as_bytes();
    let mut i = 0;
    while i + 4 <= bytes.len() {
        if bytes[i..i + 4].iter().all(u8::is_ascii_digit) {
            let token = &name[i..i + 4];
            if let Ok(y) = token.parse::<i64>() {
                if (1900..=2100).contains(&y) {
                    return Some(y);
                }
            }
        }
        i += 1;
    }
    None
}

/// Canonicalise a resolution tag to one of `4K` / `1080p` / `720p` / `480p`.
pub fn extract_resolution(name: &str) -> Option<String> {
    let lower = name.to_lowercase();
    if lower.contains("2160p") || lower.contains("uhd") || lower.contains("4k") {
        return Some("4K".to_owned());
    }
    if lower.contains("1080p") || lower.contains("fhd") {
        return Some("1080p".to_owned());
    }
    if lower.contains("720p") {
        return Some("720p".to_owned());
    }
    if lower.contains("480p") {
        return Some("480p".to_owned());
    }
    None
}

const TITLE_STOPWORDS: &[&str] = &[
    "1080p", "720p", "2160p", "480p", "hdr", "sdr", "hdr10", "dolby", "vision", "dv",
    "bluray", "blu-ray", "web", "webrip", "web-dl", "webdl", "hdtv", "dvdrip", "dvd",
    "bdrip", "brrip", "x264", "x265", "h264", "h265", "hevc", "avc", "aac", "ac3",
    "dts", "dts-hd", "truehd", "eac3", "flac", "remux", "proper", "repack", "extended",
    "imax", "remastered", "unrated", "theatrical", "multi", "dualaudio", "dual",
];

/// Strip release tags, brackets, years and separators from a raw filename stem.
pub fn clean_title(raw: &str) -> String {
    let mut s = remove_bracketed(raw, '[', ']');
    s = remove_bracketed(&s, '{', '}');
    s = remove_bracketed(&s, '(', ')');
    s = s.replace(['.', '_'], " ");

    let kept: Vec<String> = s
        .split_whitespace()
        .filter(|token| {
            if token.len() == 4 && token.chars().all(|c| c.is_ascii_digit()) {
                return false;
            }
            if is_resolution_token(token) {
                return false;
            }
            !TITLE_STOPWORDS.contains(&token.to_lowercase().as_str())
        })
        .map(|t| t.to_owned())
        .collect();

    kept.join(" ")
}

/// Parse `S01E02`, `1x02`, or a standalone `E02` episode reference.
/// Returns `(season, episode)`; `season` is `0` when only an episode is found.
pub fn parse_episode(name: &str) -> Option<(i64, i64)> {
    if let Some(r) = find_sxxexx(name) {
        return Some(r);
    }
    if let Some(r) = find_nxn(name) {
        return Some(r);
    }
    find_exx(name).map(|e| (0, e))
}

/// Detect a season folder name (`Season 1`, `s01`) and return the number.
pub fn season_from_dir(name: &str) -> Option<i64> {
    let lower = name.trim().to_lowercase();
    if let Some(rest) = lower.strip_prefix("season") {
        let rest = rest.trim();
        if !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()) {
            return rest.parse::<i64>().ok();
        }
    }
    if let Some(rest) = lower.strip_prefix('s') {
        if !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()) {
            return rest.parse::<i64>().ok();
        }
    }
    None
}

fn is_resolution_token(token: &str) -> bool {
    let lower = token.to_lowercase();
    if lower == "4k" || lower == "8k" || lower == "uhd" {
        return true;
    }
    if let Some(prefix) = lower.strip_suffix('p') {
        if !prefix.is_empty() && prefix.chars().all(|c| c.is_ascii_digit()) {
            return true;
        }
    }
    false
}

fn remove_bracketed(input: &str, open: char, close: char) -> String {
    let mut out = String::with_capacity(input.len());
    let mut depth = 0usize;
    for c in input.chars() {
        if c == open {
            depth += 1;
            continue;
        }
        if c == close {
            if depth > 0 {
                depth -= 1;
            }
            continue;
        }
        if depth == 0 {
            out.push(c);
        }
    }
    out
}

fn parse_digits(s: &str, start: usize) -> Option<(i64, usize)> {
    let bytes = s.as_bytes();
    let mut i = start;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == start {
        return None;
    }
    let value = s[start..i].parse::<i64>().ok()?;
    Some((value, i))
}

fn find_sxxexx(s: &str) -> Option<(i64, i64)> {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'S' || bytes[i] == b's' {
            if let Some((season, j)) = parse_digits(s, i + 1) {
                if j < bytes.len() && (bytes[j] == b'E' || bytes[j] == b'e') {
                    if let Some((episode, _)) = parse_digits(s, j + 1) {
                        return Some((season, episode));
                    }
                }
            }
        }
        i += 1;
    }
    None
}

fn find_nxn(s: &str) -> Option<(i64, i64)> {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            if let Some((season, j)) = parse_digits(s, i) {
                if j < bytes.len() && (bytes[j] == b'x' || bytes[j] == b'X') {
                    if let Some((episode, _)) = parse_digits(s, j + 1) {
                        return Some((season, episode));
                    }
                }
            }
        }
        i += 1;
    }
    None
}

fn find_exx(s: &str) -> Option<i64> {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let c = bytes[i];
        if c == b'E' || c == b'e' {
            let preceded = if i == 0 {
                true
            } else {
                !bytes[i - 1].is_ascii_alphanumeric()
            };
            if preceded {
                if let Some((episode, _)) = parse_digits(s, i + 1) {
                    return Some(episode);
                }
            }
        }
        i += 1;
    }
    None
}
