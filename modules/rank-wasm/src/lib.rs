//! Client-side release-metadata ranker, compiled to WebAssembly.
//!
//! This is a spike to prove standard WebAssembly runs on the target (Tizen 9.0
//! is Chromium M120, so a plain `wasm32-unknown-unknown` module needs no
//! Samsung Emscripten toolchain). It mirrors the backend's `score_stream` logic
//! so a torrent release string can be scored on-device without a network round
//! trip.
//!
//! The ABI is deliberately trivial — numeric returns, caller supplies the UTF-8
//! bytes and reads results from the exported linear memory — so no
//! `wasm-bindgen` glue is required.

/// Largest release we accept for the TV (mirrors `MAX_STREAM_BYTES`).
const MAX_STREAM_BYTES: u64 = 25 * (1 << 30);

/// Score a release string for this TV. Returns 0 when the release must be
/// rejected (remux / DTS / oversized); otherwise higher is better (resolution
/// dominates, natively-supported codecs add a bonus).
///
/// # Safety
/// `ptr`/`len` must describe valid memory for the duration of the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn release_score(ptr: *const u8, len: usize) -> u32 {
    // SAFETY: caller guarantees `ptr`/`len` describe valid memory.
    let text = unsafe { std::slice::from_raw_parts(ptr, len) };
    let Ok(text) = std::str::from_utf8(text) else {
        return 0;
    };
    let text = text.to_lowercase();

    for token in ["remux", "dts", "truehd", "true-hd"] {
        if text.contains(token) {
            return 0;
        }
    }
    if parse_size_bytes(&text).is_some_and(|size| size > MAX_STREAM_BYTES) {
        return 0;
    }

    let resolution = if text.contains("2160p") || text.contains("4k") || text.contains("uhd") {
        400
    } else if text.contains("1080p") {
        300
    } else if text.contains("720p") {
        200
    } else if text.contains("480p") {
        100
    } else {
        50
    };

    let mut score = resolution;
    for token in [
        "hevc",
        "h.265",
        "h265",
        "x265",
        "eac3",
        "ddp",
        "ac3",
        "dolby digital plus",
    ] {
        if text.contains(token) {
            score += 10;
        }
    }
    score
}

/// Parse the largest human-readable size in a release string (`6.73 GB`,
/// `1.2 GiB`) into bytes, or 0 when none is present.
///
/// # Safety
/// `ptr`/`len` must describe valid memory for the duration of the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn parse_size(ptr: *const u8, len: usize) -> u64 {
    // SAFETY: caller guarantees `ptr`/`len` describe valid memory.
    let text = unsafe { std::slice::from_raw_parts(ptr, len) };
    let Ok(text) = std::str::from_utf8(text) else {
        return 0;
    };
    parse_size_bytes(&text.to_lowercase()).unwrap_or(0)
}

fn parse_size_bytes(lower: &str) -> Option<u64> {
    const UNITS: &[(&str, u64)] = &[
        ("tb", 1 << 40),
        ("tib", 1 << 40),
        ("gb", 1 << 30),
        ("gib", 1 << 30),
        ("mb", 1 << 20),
        ("mib", 1 << 20),
        ("kb", 1 << 10),
        ("kib", 1 << 10),
    ];

    let bytes = lower.as_bytes();
    let mut best: Option<u64> = None;
    let mut i = 0;

    while i < bytes.len() {
        if !bytes[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        let start = i;
        while i < bytes.len() && (bytes[i].is_ascii_digit() || bytes[i] == b'.') {
            i += 1;
        }
        let number: String = lower[start..i].to_owned();

        let mut j = i;
        while j < bytes.len() && bytes[j] == b' ' {
            j += 1;
        }
        if let Some((_, multiplier)) = UNITS.iter().find(|(unit, _)| lower[j..].starts_with(unit))
            && let Ok(value) = number.parse::<f64>()
        {
            let size = (value * *multiplier as f64) as u64;
            if best.is_none_or(|current| size > current) {
                best = Some(size);
            }
        }
    }

    best
}

#[cfg(test)]
mod tests {
    use super::*;

    fn score(text: &str) -> u32 {
        unsafe { release_score(text.as_ptr(), text.len()) }
    }

    fn size(text: &str) -> u64 {
        unsafe { parse_size(text.as_ptr(), text.len()) }
    }

    #[test]
    fn rejects_remux_and_dts() {
        assert_eq!(score("Movie.2160p.UHD.BluRay.REMUX.DTS-HD.60 GB"), 0);
        assert_eq!(score("Movie.1080p.BluRay.DTS.8 GB"), 0);
    }

    #[test]
    fn rejects_oversized() {
        assert_eq!(score("Movie.2160p.HEVC.30 GB"), 0);
    }

    #[test]
    fn ranks_resolution_and_prefers_hevc() {
        let plain = score("Movie.2160p.15 GB");
        let hevc = score("Movie.2160p.HEVC.15 GB");
        assert!(hevc > plain);
        assert!(score("Movie.1080p.x264") > 0);
        assert!(score("Movie.2160p.HEVC") > score("Movie.720p.HEVC"));
    }

    #[test]
    fn parses_sizes() {
        assert_eq!(size("6.73 GB"), (6.73 * (1u64 << 30) as f64) as u64);
        assert_eq!(size("800 MB"), 800 * (1 << 20));
        assert_eq!(size("no size"), 0);
    }

    #[test]
    fn scores_unknown_as_unknown_not_rejected() {
        // No tokens and no size is not a *rejection* — it falls back to the
        // unknown-resolution score (50), matching the backend.
        assert_eq!(score(""), 50);
        assert_eq!(score("some unknown release"), 50);
    }
}
