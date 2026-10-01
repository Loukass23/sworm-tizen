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

use swormharbor_rank_wasm::types::{
    AudioCodec, ParsedStream, ScoreOptions, ScoredStream, Stream, TrustOptions,
};
use swormharbor_rank_wasm::{parser, scoring, trust};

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

// ---------------------------------------------------------------------------
// Harbor-core ranking (shared with the client via `swormharbor-rank-wasm`)
// ---------------------------------------------------------------------------

/// Build trust options for the shared trust gate from a resolve target.
///
/// The backend is deliberately conservative: the scam/size/placeholder filters
/// apply, but `strict` title/season/episode matching is left off so imperfect
/// addon metadata never drops a legitimately playable stream.
pub fn trust_options(
    media_type: &str,
    title: Option<&str>,
    year: Option<i64>,
    season: Option<i64>,
    episode: Option<i64>,
) -> TrustOptions {
    TrustOptions {
        kind: Some(media_type.to_owned()),
        expected_title: title
            .map(str::to_owned)
            .filter(|value| !value.trim().is_empty()),
        expected_year: year.and_then(|value| u16::try_from(value).ok()),
        expected_season: season.and_then(|value| i32::try_from(value).ok()),
        expected_episode: episode.and_then(|value| i32::try_from(value).ok()),
        strict: false,
        ..TrustOptions::default()
    }
}

/// Build score options for the shared ranker.
pub fn score_options(active_debrids: Vec<String>) -> ScoreOptions {
    ScoreOptions {
        active_debrids,
        ..ScoreOptions::default()
    }
}

/// Map a SwormHarbor debrid provider id onto Harbor's `DebridSlug` used by the ranker.
pub fn debrid_slugs(id: &str) -> Vec<String> {
    match id {
        "torbox" => vec!["tb".to_owned()],
        "realdebrid" => vec!["rd".to_owned()],
        "alldebrid" => vec!["ad".to_owned()],
        "premiumize" => vec!["pm".to_owned()],
        "debridlink" => vec!["dl".to_owned()],
        _ => Vec::new(),
    }
}

fn is_cached(stream: &ScoredStream, active_debrids: &[String]) -> bool {
    active_debrids
        .iter()
        .any(|slug| stream.parsed.cached.get(slug).copied().unwrap_or(false))
}

// ---------------------------------------------------------------------------
// SwormHarbor TV-playability guard
// ---------------------------------------------------------------------------

/// Largest release we will hand to this panel. Remuxes routinely exceed 50–80 GB
/// and stall AVPlay long before the buffer fills over residential Wi-Fi.
const TV_MAX_STREAM_BYTES: u64 = 25 * (1 << 30);

/// Audio tags the Samsung decoder cannot handle (it has no DTS/TrueHD support).
const TV_REJECTED_TOKENS: &[&str] = &["dts", "truehd", "true-hd", "dts-hd", "dtsx"];

/// Layered on top of Harbor's ranking: drop releases this TV cannot play.
///
/// Harbor's engine scores for a desktop, where a 4K REMUX with DTS-HD is ideal.
/// This panel is different — no DTS/TrueHD decoder, and very large remuxes are
/// impractical to stream — so they are removed *after* parsing and *before* the
/// trust gate. Harbor still decides the order of whatever survives.
fn tv_playable(parsed: &ParsedStream) -> bool {
    if parsed.remux {
        return false;
    }
    if matches!(
        parsed.audio.codec,
        AudioCodec::Dts | AudioCodec::DtsHdMa | AudioCodec::TrueHd
    ) {
        return false;
    }
    if parsed
        .size
        .is_some_and(|size| size > TV_MAX_STREAM_BYTES)
    {
        return false;
    }
    // The audio-codec enum can mask a secondary track (Atmos is matched first),
    // so also scan the raw release text.
    let text = format!(
        "{} {}",
        parsed.stream.name.as_deref().unwrap_or(""),
        parsed.stream.description.as_deref().unwrap_or("")
    )
    .to_lowercase();
    !TV_REJECTED_TOKENS.iter().any(|token| text.contains(token))
}

/// Parse + trust-filter + score + rank candidate entries with the shared
/// harbor-core engine, returning the survivors in best-first order.
///
/// Entry order is preserved across the round trip via the ranker's
/// `addon_return_idx`, so the caller gets the original [`StreamEntry`]s back.
pub fn rank_entries(
    entries: Vec<StreamEntry>,
    trust_opts: &TrustOptions,
    score_opts: &ScoreOptions,
) -> Vec<StreamEntry> {
    let raw: Vec<Stream> = entries
        .iter()
        .enumerate()
        .map(|(index, entry)| Stream {
            name: entry.name.clone(),
            title: entry.description.clone(),
            description: entry.description.clone(),
            info_hash: entry.info_hash.clone(),
            url: entry.url.clone(),
            addon_id: entry.addon_id.clone().unwrap_or_default(),
            addon_name: entry.addon_name.clone().unwrap_or_default(),
            addon_return_idx: Some(index as u32),
            ..Stream::default()
        })
        .collect();

    let parsed = raw
        .into_iter()
        .map(parser::parse_stream)
        .filter(tv_playable)
        .collect();
    let trust_result = trust::apply_trust(parsed, trust_opts);
    let corpus = scoring::compute_corpus_stats(&trust_result.keep, score_opts);
    let scored = trust_result
        .keep
        .into_iter()
        .map(|parsed| scoring::score_stream(parsed, score_opts, &corpus))
        .collect();

    let mut ranked = scoring::rank_and_pick(
        scored,
        &score_opts.active_debrids,
        score_opts.respect_addon_order,
    )
    .all;

    // Best-first for the caller: cached releases first (they resolve instantly),
    // then by score. Mirrors the ranker's own preference without relying on
    // addon priority, which SwormHarbor does not set.
    ranked.sort_by(|a, b| {
        let cached_a = is_cached(a, &score_opts.active_debrids);
        let cached_b = is_cached(b, &score_opts.active_debrids);
        cached_b.cmp(&cached_a).then_with(|| b.score.total_cmp(&a.score))
    });

    ranked
        .into_iter()
        .filter_map(|stream| {
            let index = stream.parsed.stream.addon_return_idx? as usize;
            entries.get(index).cloned()
        })
        .collect()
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
/// the best playable URL, using the default trust/score configuration.
pub async fn resolve_target(
    stream_addons: &[StremioAddon],
    debrid: Arc<dyn DebridProvider>,
    target_id: &str,
    media_type: &str,
) -> Option<ResolvedStream> {
    let trust_opts = trust_options(media_type, None, None, None, None);
    let score_opts = score_options(debrid_slugs(debrid.id()));
    resolve_target_with_trust(
        stream_addons,
        debrid,
        target_id,
        media_type,
        &trust_opts,
        &score_opts,
    )
    .await
}

/// Query the stream addons (with debrid fallback) for a target id and return
/// every playable candidate, best-first, ranked with the shared harbor-core
/// engine. Powers the client's stream picker.
pub async fn resolve_candidates_with_trust(
    stream_addons: &[StremioAddon],
    debrid: Arc<dyn DebridProvider>,
    target_id: &str,
    media_type: &str,
    trust_opts: &TrustOptions,
    score_opts: &ScoreOptions,
) -> Vec<ResolvedStream> {
    if stream_addons.is_empty() {
        return Vec::new();
    }

    let providers: Vec<Arc<dyn Provider>> = stream_addons
        .iter()
        .cloned()
        .map(|addon| Arc::new(addon) as Arc<dyn Provider>)
        .collect();

    let resolver = Resolver::new(providers, debrid);
    resolver
        .resolve_ranked(target_id, media_type, trust_opts, score_opts)
        .await
        .unwrap_or_default()
}

/// Query the stream addons (with debrid fallback) for a target id and return
/// the best playable URL, ranking candidates with the shared harbor-core engine.
pub async fn resolve_target_with_trust(
    stream_addons: &[StremioAddon],
    debrid: Arc<dyn DebridProvider>,
    target_id: &str,
    media_type: &str,
    trust_opts: &TrustOptions,
    score_opts: &ScoreOptions,
) -> Option<ResolvedStream> {
    // The resolver returns candidates best-first, so the head is the pick.
    resolve_candidates_with_trust(
        stream_addons,
        debrid,
        target_id,
        media_type,
        trust_opts,
        score_opts,
    )
    .await
    .into_iter()
    .next()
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
    let trust_opts = trust_options(
        &query.media_type,
        Some(query.title.as_str()),
        query.year,
        query.season,
        query.episode,
    );
    let score_opts = score_options(debrid_slugs(debrid.id()));
    let stream = resolve_target_with_trust(
        stream_addons,
        debrid,
        &target_id,
        &query.media_type,
        &trust_opts,
        &score_opts,
    )
    .await?;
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

    fn torrent_entry(name: &str, hash: &str) -> StreamEntry {
        StreamEntry {
            url: None,
            info_hash: Some(hash.to_owned()),
            magnet: None,
            name: Some(name.to_owned()),
            description: Some(name.to_owned()),
            quality: None,
            addon_id: Some("stremio".to_owned()),
            addon_name: Some("torrentio.strem.fun".to_owned()),
        }
    }

    #[test]
    fn rank_entries_filters_scams_and_orders_best_first() {
        let entries = vec![
            torrent_entry("Movie.2020.720p.WEB-DL.x264.1.2 GB", "aaaa"),
            torrent_entry("Movie.2020.2160p.WEB-DL.HEVC.DDP5.1.12 GB", "bbbb"),
            // A 1 MB "release" is a stub and must be filtered by the trust gate.
            torrent_entry("Movie.2020.720p.WEB.1 MB", "cccc"),
        ];
        let trust_opts = trust_options("movie", Some("Movie"), Some(2020), None, None);
        let score_opts = score_options(vec!["tb".to_owned()]);

        let ranked = rank_entries(entries, &trust_opts, &score_opts);

        assert_eq!(ranked.len(), 2, "the stub should be trust-rejected");
        assert!(
            ranked[0].name.as_deref().unwrap().contains("2160p"),
            "the 4K HEVC release should rank first, got {:?}",
            ranked[0].name
        );
        // Provenance is preserved through the round trip.
        assert_eq!(ranked[0].addon_name.as_deref(), Some("torrentio.strem.fun"));
    }

    #[test]
    fn rank_entries_prefers_cached_on_active_debrid() {
        let cached = torrent_entry("Movie.2020.1080p.WEB-DL.HEVC.DDP5.1.4 GB", "dddd");
        let mut cached = cached;
        // Torrentio-style cached marker for TorBox.
        cached.description = Some("Movie.2020.1080p.WEB-DL.HEVC.DDP5.1.4 GB [TB+]".to_owned());
        let uncached = torrent_entry("Movie.2020.2160p.WEB-DL.HEVC.DDP5.1.12 GB", "eeee");

        let trust_opts = trust_options("movie", Some("Movie"), Some(2020), None, None);
        let score_opts = score_options(vec!["tb".to_owned()]);
        let ranked = rank_entries(vec![uncached, cached], &trust_opts, &score_opts);

        assert_eq!(ranked.len(), 2);
        assert!(
            ranked[0].description.as_deref().unwrap().contains("[TB+]"),
            "the cached release should rank first, got {:?}",
            ranked[0].description
        );
    }

    #[test]
    fn rank_entries_drops_releases_the_tv_cannot_play() {
        let entries = vec![
            // 4K REMUX + DTS-HD (74 GB): no DTS decoder and impractical to stream.
            torrent_entry(
                "Fight Club 1999 REPACK 2160p UHD Blu-ray Remux HDR HEVC DTS-HD MA 5.1-CiNEPHiLES.74.43 GB",
                "aaaa",
            ),
            // A clean 4K HEVC + DD+ release the panel can hardware-decode.
            torrent_entry("Fight.Club.1999.2160p.WEB-DL.HEVC.DDP5.1.12 GB", "bbbb"),
        ];
        let trust_opts = trust_options("movie", Some("Fight Club"), Some(1999), None, None);
        let score_opts = score_options(vec!["tb".to_owned()]);

        let ranked = rank_entries(entries, &trust_opts, &score_opts);

        assert_eq!(ranked.len(), 1, "the remux/DTS release must be dropped");
        assert!(
            ranked[0].name.as_deref().unwrap().contains("WEB-DL"),
            "the playable release should survive, got {:?}",
            ranked[0].name
        );
    }

    #[test]
    fn rank_entries_drops_oversized_releases() {
        let entry = torrent_entry("Movie.2020.2160p.WEB-DL.HEVC.AAC.30 GB", "cccc");
        let trust_opts = trust_options("movie", Some("Movie"), Some(2020), None, None);
        let score_opts = score_options(vec!["tb".to_owned()]);
        assert!(
            rank_entries(vec![entry], &trust_opts, &score_opts).is_empty(),
            "a 30 GB release exceeds the TV's 25 GB ceiling"
        );
    }
}
