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

/// Return the byte offset where the first episode marker (`S01E01`, `1x02`,
/// `E03`) begins, if any. Used to split the series title from its episode
/// suffix in a flat filename (`Stranger.Things.S01E01` -> title + offset).
pub fn find_episode_marker(name: &str) -> Option<usize> {
    let mut best: Option<usize> = None;
    let mut consider = |idx: usize| {
        best = Some(best.map_or(idx, |current| current.min(idx)));
    };
    if let Some(i) = find_sxxexx_start(name) {
        consider(i);
    }
    if let Some(i) = find_nxn_start(name) {
        consider(i);
    }
    if let Some(i) = find_exx_start(name) {
        consider(i);
    }
    best
}

/// Derive a series title from a raw filename stem by taking the text before the
/// first episode marker and cleaning it (`Stranger.Things.S01E01.1080p` ->
/// `Stranger Things`). Returns `None` when no usable title can be inferred.
///
/// This is what rescues a flat library layout (`Shows/Stranger Things S01E01.mp4`)
/// from falling back to `"Unknown Series"`.
pub fn series_title_from_stem(stem: &str) -> Option<String> {
    let prefix = match find_episode_marker(stem) {
        Some(index) => &stem[..index],
        None => stem,
    };
    let cleaned = clean_title(prefix);
    let cleaned = strip_trailing_season_token(&cleaned);
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

/// Drop a trailing standalone season token (`Show S01` -> `Show`).
fn strip_trailing_season_token(title: &str) -> String {
    let mut tokens: Vec<&str> = title.split_whitespace().collect();
    while let Some(last) = tokens.last() {
        let lower = last.to_lowercase();
        let is_season = lower
            .strip_prefix('s')
            .map(|rest| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()))
            .unwrap_or(false);
        if is_season {
            tokens.pop();
        } else {
            break;
        }
    }
    tokens.join(" ")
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

/// Byte offset of an `SxxExx` marker, if present.
fn find_sxxexx_start(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'S' || bytes[i] == b's' {
            if let Some((_, j)) = parse_digits(s, i + 1) {
                if j < bytes.len() && (bytes[j] == b'E' || bytes[j] == b'e') {
                    if parse_digits(s, j + 1).is_some() {
                        return Some(i);
                    }
                }
            }
        }
        i += 1;
    }
    None
}

/// Byte offset of an `NxN` marker, if present.
fn find_nxn_start(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            if let Some((_, j)) = parse_digits(s, i) {
                if j < bytes.len() && (bytes[j] == b'x' || bytes[j] == b'X') {
                    if parse_digits(s, j + 1).is_some() {
                        return Some(i);
                    }
                }
            }
        }
        i += 1;
    }
    None
}

/// Byte offset of a standalone `Exx` marker (episode-only), if present.
fn find_exx_start(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let c = bytes[i];
        if c == b'E' || c == b'e' {
            let preceded = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
            if preceded && parse_digits(s, i + 1).is_some() {
                return Some(i);
            }
        }
        i += 1;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_release_style_episode_names() {
        assert_eq!(parse_episode("Test.Show.S01E01.720p"), Some((1, 1)));
        assert_eq!(parse_episode("Show.1x05"), Some((1, 5)));
        assert_eq!(parse_episode("Show.E09"), Some((0, 9)));
        assert_eq!(parse_episode("No.Marker.Here"), None);
    }

    #[test]
    fn series_title_strips_episode_and_release_tags() {
        assert_eq!(
            series_title_from_stem("Stranger.Things.S01E01.1080p.WEB").as_deref(),
            Some("Stranger Things")
        );
        assert_eq!(
            series_title_from_stem("Stranger Things S01E01").as_deref(),
            Some("Stranger Things")
        );
        assert_eq!(
            series_title_from_stem("Breaking.Bad.1x05.720p").as_deref(),
            Some("Breaking Bad")
        );
        assert_eq!(
            series_title_from_stem("The.Expanse.E05").as_deref(),
            Some("The Expanse")
        );
    }

    #[test]
    fn series_title_handles_separated_season_and_episode() {
        assert_eq!(
            series_title_from_stem("Some.Show.S01.E04").as_deref(),
            Some("Some Show")
        );
    }

    #[test]
    fn series_title_returns_none_when_empty() {
        assert_eq!(series_title_from_stem("S01E01"), None);
        assert_eq!(series_title_from_stem("   "), None);
    }

    #[test]
    fn episode_marker_offset_is_earliest_hit() {
        assert_eq!(find_episode_marker("Show.S01E02.1080p"), Some(5));
        assert_eq!(find_episode_marker("Show.1x02"), Some(5));
        assert_eq!(find_episode_marker("Show Season 1"), None);
    }
}
