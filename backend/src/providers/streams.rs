//! End-to-end stream resolution.
//!
//! Ties a library item (title + optional season/episode) to a playable HTTP URL:
//!
//! 1. Resolve an IMDb id via the metadata addons (Cinemeta by default) when the
//!    item does not already carry one.
//! 2. Build the Stremio target id (`tt…` for movies, `tt…:S:E` for episodes).
//! 3. Query the configured stream addons and route torrent candidates through
//!    the debrid provider (TorBox) to obtain a direct URL.
//! 4. Pick the best candidate (highest known quality).
//!
//! Everything is best-effort: no addon, no match, or a network/torrent failure
//! simply yields `None`, and the caller degrades to the local file.

use std::sync::Arc;

use super::stremio::{best_match, StremioAddon};
use super::{DebridProvider, Provider, ResolvedStream, Resolver, StreamEntry};

/// Fallback metadata addon used to map a title to an IMDb id when the
/// configured addons do not expose a searchable meta catalog. Torrentio, for
/// example, is stream-only, so it cannot answer `meta`/`catalog` requests.
pub const DEFAULT_META_ADDON: &str = "https://v3-cinemeta.strem.io";

/// What to resolve, as derived from a library item.
#[derive(Debug, Clone)]
pub struct StreamQuery {
    pub title: String,
    pub year: Option<i64>,
    /// `movie` or `series`.
    pub media_type: String,
    pub season: Option<i64>,
    pub episode: Option<i64>,
    /// Known IMDb id (e.g. from a previous resolve), when available.
    pub imdb_id: Option<String>,
}

/// Build the Stremio target id for a stream lookup. Episodes use the
/// `imdb:season:episode` form understood by Torrentio and friends.
pub fn build_target_id(
    imdb: &str,
    media_type: &str,
    season: Option<i64>,
    episode: Option<i64>,
) -> String {
    if media_type == "series"
        && let (Some(season), Some(episode)) = (season, episode)
    {
        return format!("{imdb}:{season}:{episode}");
    }
    imdb.to_owned()
}

/// Higher is better. Unknown qualities rank below every known one.
pub fn quality_rank(quality: Option<&str>) -> u8 {
    match quality {
        Some("4K") => 40,
        Some("1080p") => 30,
        Some("720p") => 20,
        Some("480p") => 10,
        _ => 0,
    }
}

/// Largest release we will hand to the TV. Remuxes routinely exceed 50–80 GB;
/// on residential Wi-Fi they stall AVPlay long before finishing the buffer.
pub const MAX_STREAM_BYTES: u64 = 25 * (1 << 30);

/// Audio/video features that modern Samsung TVs (this is a Tizen 9.0 panel)
/// cannot decode in the player path. Applied case-insensitively.
const REJECTED_TOKENS: &[&str] = &["remux", "dts", "truehd", "true-hd"];

/// Codecs/containers the TV handles natively; each earns a small bonus so a
/// well-encoded release outranks a same-resolution one with an unknown codec.
const PREFERRED_TOKENS: &[&str] = &[
    "hevc", "h.265", "h265", "x265", "eac3", "ddp", "ac3", "dolby digital plus",
];

/// Combine the fields that may carry release metadata into one lowercased blob.
fn stream_text(name: Option<&str>, description: Option<&str>, quality: Option<&str>) -> String {
    format!(
        "{} {} {}",
        name.unwrap_or(""),
        description.unwrap_or(""),
        quality.unwrap_or("")
    )
    .to_lowercase()
}

/// Parse a human-readable size (`6.73 GB`, `1.2 GiB`, `800 MB`) into bytes.
///
/// Torrent release names use binary units interchangeably with their decimal
/// spelling, so `GB`/`GiB` are both treated as 2^30. Returns the largest size
/// found, or `None` when the text carries no size.
pub fn parse_size_bytes(text: &str) -> Option<u64> {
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

    let lower = text.to_lowercase();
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

/// Detect the video codec named in free-text release metadata, if any.
///
/// Order matters: `hevc`/`h265` are checked before the generic `h.264`/`avc`
/// family so a `H.265` tag is never mistaken for H.264.
pub fn parse_codec(text: &str) -> Option<&'static str> {
    const CODECS: &[(&str, &str)] = &[
        ("av1", "AV1"),
        ("hevc", "HEVC"),
        ("h.265", "HEVC"),
        ("h265", "HEVC"),
        ("x265", "HEVC"),
        ("h.264", "H.264"),
        ("h264", "H.264"),
        ("x264", "H.264"),
        ("avc", "H.264"),
        ("vp9", "VP9"),
        ("mpeg2", "MPEG-2"),
    ];

    let lower = text.to_lowercase();
    CODECS
        .iter()
        .find(|(token, _)| lower.contains(token))
        .map(|(_, name)| *name)
}

/// Detect a resolution token in free-text release metadata, normalized to the
/// panel's conventional labels (`2160p`, `1080p`, `720p`, `480p`).
pub fn parse_resolution(text: &str) -> Option<&'static str> {
    let lower = text.to_lowercase();
    if lower.contains("2160p") || lower.contains("4k") || lower.contains("uhd") {
        Some("2160p")
    } else if lower.contains("1080p") {
        Some("1080p")
    } else if lower.contains("720p") {
        Some("720p")
    } else if lower.contains("480p") {
        Some("480p")
    } else {
        None
    }
}

/// Score a candidate release for this TV, or `None` when it must be rejected.
/// Order of operations: hard rejects (unsupported codecs, oversized) first,
/// then a score dominated by resolution with small bonuses for natively
/// supported codecs.
pub fn score_stream(
    name: Option<&str>,
    description: Option<&str>,
    quality: Option<&str>,
) -> Option<u32> {
    let text = stream_text(name, description, quality);

    if REJECTED_TOKENS.iter().any(|token| text.contains(token)) {
        return None;
    }
    if let Some(size) = parse_size_bytes(&text)
        && size > MAX_STREAM_BYTES
    {
        return None;
    }

    let mut score = resolution_rank(&text, quality);
    for token in PREFERRED_TOKENS {
        if text.contains(token) {
            score += 10;
        }
    }
    Some(score)
}

/// Score a raw candidate before debrid, so only the best are attempted.
pub fn entry_score(entry: &StreamEntry) -> Option<u32> {
    score_stream(
        entry.name.as_deref(),
        entry.description.as_deref(),
        entry.quality.as_deref(),
    )
}

fn resolved_score(stream: &ResolvedStream) -> Option<u32> {
    score_stream(
        stream.name.as_deref(),
        stream.description.as_deref(),
        stream.quality.as_deref(),
    )
}

/// Prefer 4K/2160p, then 1080p, 720p, 480p; fall back to the normalized
/// `quality` field when the free-text release name does not name a resolution.
fn resolution_rank(text: &str, quality: Option<&str>) -> u32 {
    if text.contains("2160p") || text.contains("4k") || text.contains("uhd") {
        400
    } else if text.contains("1080p") {
        300
    } else if text.contains("720p") {
        200
    } else if text.contains("480p") {
        100
    } else {
        match quality_rank(quality) {
            rank if rank > 0 => rank as u32 * 10,
            _ => 50,
        }
    }
}

/// Pick the best resolved stream for the TV, discarding anything rejected by
/// [`score_stream`].
pub fn best_stream(streams: &[ResolvedStream]) -> Option<&ResolvedStream> {
    streams
        .iter()
        .filter_map(|stream| resolved_score(stream).map(|score| (score, stream)))
        .max_by_key(|(score, _)| *score)
        .map(|(_, stream)| stream)
}

/// Resolve an IMDb id by searching the metadata addons for `title` (+year).
pub async fn lookup_imdb_id(
    addons: &[StremioAddon],
    media_type: &str,
    title: &str,
    year: Option<i64>,
) -> Option<String> {
    if title.trim().is_empty() {
        return None;
    }

    for addon in addons {
        let Ok(catalog) = addon.search_catalog(media_type).await else {
            continue;
        };
        let Ok(results) = addon.search_meta(media_type, &catalog, title).await else {
            continue;
        };
        if let Some(best) = best_match(&results, title, year) {
            return Some(best.id.clone());
        }
    }

    None
}

/// Query the stream addons (with debrid fallback) for a target id and return
/// the best playable URL.
pub async fn resolve_target(
    stream_addons: &[StremioAddon],
    debrid: Arc<dyn DebridProvider>,
    target_id: &str,
    media_type: &str,
) -> Option<ResolvedStream> {
    if stream_addons.is_empty() {
        return None;
    }

    let providers: Vec<Arc<dyn Provider>> = stream_addons
        .iter()
        .cloned()
        .map(|addon| Arc::new(addon) as Arc<dyn Provider>)
        .collect();

    let resolver = Resolver::new(providers, debrid);
    let streams = resolver.resolve(target_id, media_type).await.ok()?;
    best_stream(&streams).cloned()
}

/// Convenience: resolve a [`StreamQuery`] end to end, returning the target id
/// (useful as a cache key) alongside the chosen stream.
pub async fn resolve_query(
    meta_addons: &[StremioAddon],
    stream_addons: &[StremioAddon],
    debrid: Arc<dyn DebridProvider>,
    query: &StreamQuery,
) -> Option<(String, ResolvedStream)> {
    let imdb = match query.imdb_id.clone() {
        Some(id) if !id.is_empty() => id,
        _ => lookup_imdb_id(meta_addons, &query.media_type, &query.title, query.year).await?,
    };

    let target_id = build_target_id(
        &imdb,
        &query.media_type,
        query.season,
        query.episode,
    );
    let stream = resolve_target(stream_addons, debrid, &target_id, &query.media_type).await?;
    Some((target_id, stream))
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use serde_json::{json, Value};

    use crate::providers::{HttpTransport, ProviderError, ProviderResult, StreamEntry};

    struct StubTransport {
        manifest: Option<Value>,
    }

    #[async_trait]
    impl HttpTransport for StubTransport {
        async fn get_json(&self, url: &str, _token: Option<&str>) -> ProviderResult<Value> {
            if url.ends_with("/manifest.json") {
                return self
                    .manifest
                    .clone()
                    .ok_or(ProviderError::NotFound);
            }
            if url.contains("/catalog/movie/") {
                return Ok(json!({ "metas": [
                    { "id": "tt1375666", "type": "movie", "name": "Inception", "releaseInfo": "2010" }
                ] }));
            }
            if url.contains("/catalog/series/") {
                return Ok(json!({ "metas": [
                    { "id": "tt4574334", "type": "series", "name": "Stranger Things", "releaseInfo": "2016" }
                ] }));
            }
            if url.contains("/stream/") {
                return Ok(json!({ "streams": [
                    { "name": "Torrentio 720p", "infoHash": "aabb" },
                    { "name": "Torrentio 1080p", "infoHash": "ccdd" }
                ] }));
            }
            Err(ProviderError::NotFound)
        }

        async fn post_json(
            &self,
            _url: &str,
            _token: Option<&str>,
            _body: &Value,
        ) -> ProviderResult<Value> {
            unreachable!()
        }
    }

    struct StubDebrid;

    #[async_trait]
    impl DebridProvider for StubDebrid {
        fn id(&self) -> &'static str {
            "torbox"
        }

        async fn resolve(&self, entry: &StreamEntry) -> ProviderResult<String> {
            let hash = entry
                .info_hash
                .clone()
                .ok_or_else(|| ProviderError::Config("no hash".into()))?;
            Ok(format!("https://debrid.example/{hash}.mp4"))
        }
    }

    fn meta_addon() -> StremioAddon {
        let transport: Arc<dyn HttpTransport> = Arc::new(StubTransport {
            manifest: Some(json!({ "catalogs": [
                { "type": "movie", "id": "top", "extra": [{ "name": "search" }] },
                { "type": "series", "id": "top", "extra": [{ "name": "search" }] }
            ] })),
        });
        StremioAddon::new(DEFAULT_META_ADDON, transport)
    }

    fn stream_addon() -> StremioAddon {
        let transport: Arc<dyn HttpTransport> = Arc::new(StubTransport { manifest: None });
        StremioAddon::new("https://torrentio.strem.fun/manifest.json", transport)
    }

    #[test]
    fn target_id_appends_season_and_episode_for_series_only() {
        assert_eq!(build_target_id("tt1", "movie", Some(1), Some(2)), "tt1");
        assert_eq!(build_target_id("tt1", "series", Some(1), Some(2)), "tt1:1:2");
        assert_eq!(build_target_id("tt1", "series", None, None), "tt1");
    }

    #[test]
    fn best_stream_ranks_known_qualities() {
        let stream = |q: Option<&str>| ResolvedStream {
            url: format!("https://x/{}", q.unwrap_or("none")),
            name: None,
            description: None,
            quality: q.map(str::to_owned),
            via: "stremio".into(),
        };
        let streams = vec![stream(Some("720p")), stream(None), stream(Some("1080p"))];
        assert_eq!(best_stream(&streams).unwrap().quality.as_deref(), Some("1080p"));

        let none = vec![stream(None), stream(Some("480p"))];
        assert_eq!(best_stream(&none).unwrap().quality.as_deref(), Some("480p"));
        assert!(best_stream(&[]).is_none());
    }

    fn resolved(name: &str, description: &str) -> ResolvedStream {
        ResolvedStream {
            url: format!("https://cdn.example/{name}"),
            name: Some(name.to_owned()),
            description: Some(description.to_owned()),
            quality: None,
            via: "torbox".into(),
        }
    }

    #[test]
    fn best_stream_prefers_reasonable_4k_hevc_over_huge_remux() {
        let hevc = resolved("4k-hevc", "Movie.2160p.WEB-DL.HEVC.DDP5.1.15.5 GB");
        let remux = resolved("4k-remux", "Movie.2160p.UHD.BluRay.REMUX.DV.HDR.DTS-HD.60 GB");
        let dts = resolved("1080p-dts", "Movie.1080p.BluRay.DTS.8 GB");

        let streams = vec![remux.clone(), dts.clone(), hevc.clone()];
        let best = best_stream(&streams).expect("a playable stream should survive");
        assert_eq!(best.name.as_deref(), Some("4k-hevc"));

        // The 60 GB Remux and the DTS release are rejected outright.
        assert!(resolved_score(&remux).is_none(), "remux must be rejected");
        assert!(resolved_score(&dts).is_none(), "dts must be rejected");

        // When every candidate is rejected there is nothing to return.
        assert!(best_stream(&[remux, dts]).is_none());
    }

    #[test]
    fn score_rejects_oversized_and_parses_sizes() {
        // 30 GB exceeds the 25 GB ceiling even without a banned codec.
        assert!(score_stream(Some("4K"), Some("2160p.HEVC.30 GB"), None).is_none());
        // 15 GB is fine.
        assert!(score_stream(Some("4K"), Some("2160p.HEVC.15 GB"), None).is_some());

        let size = parse_size_bytes("6.73 gb").unwrap();
        assert!(size > 6_000_000_000 && size < 8_000_000_000, "got {size}");
        assert_eq!(parse_size_bytes("no size here"), None);

        // Preferred codec outranks an otherwise equal release.
        let preferred = score_stream(Some("4K"), Some("2160p.HEVC.15 GB"), None).unwrap();
        let plain = score_stream(Some("4K"), Some("2160p.15 GB"), None).unwrap();
        assert!(preferred > plain);
    }

    #[tokio::test]
    async fn lookup_finds_imdb_id_via_meta_catalog() {
        let addons = vec![meta_addon()];
        let id = lookup_imdb_id(&addons, "series", "Stranger Things", Some(2016)).await;
        assert_eq!(id.as_deref(), Some("tt4574334"));

        let id = lookup_imdb_id(&addons, "movie", "Inception", Some(2010)).await;
        assert_eq!(id.as_deref(), Some("tt1375666"));
    }

    #[tokio::test]
    async fn resolve_query_maps_episode_and_routes_through_debrid() {
        let meta = vec![meta_addon()];
        let stream = vec![stream_addon()];
        let query = StreamQuery {
            title: "Stranger Things".into(),
            year: Some(2016),
            media_type: "series".into(),
            season: Some(1),
            episode: Some(1),
            imdb_id: None,
        };

        let (target_id, resolved) =
            resolve_query(&meta, &stream, Arc::new(StubDebrid), &query)
                .await
                .unwrap();
        assert_eq!(target_id, "tt4574334:1:1");
        assert_eq!(resolved.url, "https://debrid.example/ccdd.mp4");
        assert_eq!(resolved.quality.as_deref(), Some("1080p"));
        assert_eq!(resolved.via, "torbox");
    }

    #[tokio::test]
    async fn resolve_query_returns_none_without_addons() {
        let query = StreamQuery {
            title: "Anything".into(),
            year: None,
            media_type: "movie".into(),
            season: None,
            episode: None,
            imdb_id: Some("tt1".into()),
        };
        assert!(resolve_query(&[], &[], Arc::new(StubDebrid), &query).await.is_none());
    }
}
