//! Stremio addon protocol consumer.
//!
//! Fetches and deserialises the standard addon endpoint
//! `/{resource}/{type}/{id}.json` — specifically the `stream` resource — and
//! extracts HTTP URLs, info hashes and magnet links. This is the same contract
//! used by AIOStreams and other addon-protocol scrapers.

use std::sync::Arc;

use async_trait::async_trait;
use serde_json::Value;

use super::{HttpTransport, Provider, ProviderError, ProviderResult, StreamEntry};

#[derive(Clone)]
pub struct StremioAddon {
    base_url: String,
    transport: Arc<dyn HttpTransport>,
}

impl StremioAddon {
    pub fn new(base_url: impl Into<String>, transport: Arc<dyn HttpTransport>) -> Self {
        Self {
            base_url: normalize_base(&base_url.into()),
            transport,
        }
    }

    fn stream_url(&self, media_type: &str, target_id: &str) -> String {
        format!("{}/stream/{}/{}.json", self.base_url, media_type, target_id)
    }

    /// Fetch the addon manifest and return the id of the first catalog for
    /// `media_type` that supports a `search` extra (Cinemeta's `top` catalog
    /// does). Used once per (addon, type) so the manifest is not re-fetched for
    /// every library item.
    pub async fn search_catalog(&self, media_type: &str) -> ProviderResult<String> {
        let url = format!("{}/manifest.json", self.base_url);
        let json = self.transport.get_json(&url, None).await?;
        parse_search_catalog(&json, media_type)
            .ok_or_else(|| ProviderError::Parse(format!("no searchable catalog for `{media_type}`")))
    }

    /// Search an addon catalog by free-text query, returning candidate metas.
    pub async fn search_meta(
        &self,
        media_type: &str,
        catalog_id: &str,
        query: &str,
    ) -> ProviderResult<Vec<Meta>> {
        let url = format!(
            "{}/catalog/{}/{}/search={}.json",
            self.base_url,
            media_type,
            catalog_id,
            encode_query(query)
        );
        let json = self.transport.get_json(&url, None).await?;
        parse_meta_list(&json)
    }

    /// Fetch the full meta object for an id, which carries `poster`/`background`.
    pub async fn meta(&self, media_type: &str, id: &str) -> ProviderResult<Meta> {
        let url = format!("{}/meta/{}/{}.json", self.base_url, media_type, id);
        let json = self.transport.get_json(&url, None).await?;
        parse_meta_response(&json, media_type)
    }
}

/// Normalise an addon base URL. Configured addons are typically given as
/// manifest URLs (`https://torrentio.strem.fun/manifest.json`), but every
/// endpoint is built relative to the addon root, so the `manifest.json`
/// suffix (and any trailing slash) must be stripped.
fn normalize_base(base: &str) -> String {
    let trimmed = base.trim().trim_end_matches('/');
    trimmed.strip_suffix("/manifest.json").unwrap_or(trimmed).to_owned()
}

#[async_trait]
impl Provider for StremioAddon {
    fn id(&self) -> &'static str {
        "stremio"
    }

    async fn resolve_stream(&self, target_id: &str, media_type: &str) -> ProviderResult<Vec<StreamEntry>> {
        let url = self.stream_url(media_type, target_id);
        let json = self.transport.get_json(&url, None).await?;
        parse_stream_response(&json)
    }
}

/// Parse a Stremio addon stream response into [`StreamEntry`]s.
pub fn parse_stream_response(json: &Value) -> ProviderResult<Vec<StreamEntry>> {
    let streams = json
        .get("streams")
        .and_then(|s| s.as_array())
        .ok_or_else(|| ProviderError::Parse("missing `streams` array".to_owned()))?;

    let mut out = Vec::with_capacity(streams.len());
    for stream in streams {
        let url = stream
            .get("url")
            .and_then(|v| v.as_str())
            .or_else(|| stream.get("externalUrl").and_then(|v| v.as_str()))
            .map(str::to_owned);

        let info_hash = stream
            .get("infoHash")
            .and_then(|v| v.as_str())
            .map(|s| s.to_lowercase());

        let magnet = stream
            .get("magnet")
            .and_then(|v| v.as_str())
            .map(str::to_owned);

        // Torrentio (and similar addons) put the provider/quality line in
        // `name` and the full release description — filename, size, codec tags —
        // in `title`. Keep both so ranking can see the detail.
        let description = stream.get("title").and_then(|v| v.as_str()).map(str::to_owned);
        let name = stream
            .get("name")
            .and_then(|v| v.as_str())
            .or_else(|| stream.get("title").and_then(|v| v.as_str()))
            .map(str::to_owned);

        let quality = name
            .as_deref()
            .and_then(guess_quality)
            .or_else(|| description.as_deref().and_then(guess_quality));

        out.push(StreamEntry {
            url,
            info_hash,
            magnet,
            name,
            description,
            quality,
        });
    }

    Ok(out)
}

/// Best-effort resolution/quality extraction from a stream name.
fn guess_quality(name: &str) -> Option<String> {
    let lower = name.to_lowercase();
    if lower.contains("2160p") || lower.contains("4k") {
        return Some("4K".to_owned());
    }
    if lower.contains("1080p") {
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

// ---------------------------------------------------------------------------
// Meta resource (artwork)
// ---------------------------------------------------------------------------

/// The subset of a Stremio meta object this app cares about: artwork.
#[derive(Debug, Clone, PartialEq)]
pub struct Meta {
    pub id: String,
    pub meta_type: String,
    pub name: String,
    pub poster: Option<String>,
    pub background: Option<String>,
    pub release_info: Option<String>,
}

impl Meta {
    /// The artwork pair, preferring a wide `background` for the Hero and the
    /// portrait `poster` for cards.
    pub fn artwork(&self) -> (Option<String>, Option<String>) {
        (self.poster.clone(), self.background.clone())
    }
}

/// Find the first catalog id for `media_type` that advertises a `search` extra.
fn parse_search_catalog(json: &Value, media_type: &str) -> Option<String> {
    json.get("catalogs")?
        .as_array()?
        .iter()
        .find(|catalog| {
            catalog.get("type").and_then(|v| v.as_str()) == Some(media_type)
                && catalog
                    .get("extra")
                    .and_then(|v| v.as_array())
                    .map(|extras| {
                        extras
                            .iter()
                            .any(|e| e.get("name").and_then(|v| v.as_str()) == Some("search"))
                    })
                    .unwrap_or(false)
        })
        .and_then(|catalog| catalog.get("id"))
        .and_then(|v| v.as_str())
        .map(str::to_owned)
}

/// Parse a catalog response (`{ "metas": [ ... ] }`).
pub fn parse_meta_list(json: &Value) -> ProviderResult<Vec<Meta>> {
    let metas = json
        .get("metas")
        .and_then(|v| v.as_array())
        .ok_or_else(|| ProviderError::Parse("missing `metas` array".to_owned()))?;
    Ok(metas
        .iter()
        .filter_map(|value| parse_meta_object(value, "movie"))
        .collect())
}

/// Parse a meta response (`{ "meta": { ... } }`).
fn parse_meta_response(json: &Value, media_type: &str) -> ProviderResult<Meta> {
    let meta = json
        .get("meta")
        .ok_or_else(|| ProviderError::Parse("missing `meta` object".to_owned()))?;
    parse_meta_object(meta, media_type)
        .ok_or_else(|| ProviderError::Parse("meta missing `id`".to_owned()))
}

fn parse_meta_object(value: &Value, default_type: &str) -> Option<Meta> {
    let id = value.get("id").and_then(|v| v.as_str())?.to_owned();
    let name = value
        .get("name")
        .and_then(|v| v.as_str())
        .or_else(|| value.get("title").and_then(|v| v.as_str()))
        .unwrap_or(&id)
        .to_owned();
    let meta_type = value
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or(default_type)
        .to_owned();
    let poster = value
        .get("poster")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let background = value
        .get("background")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or_else(|| poster.clone());
    let release_info = value
        .get("releaseInfo")
        .and_then(|v| v.as_str())
        .map(str::to_owned);

    Some(Meta {
        id,
        meta_type,
        name,
        poster,
        background,
        release_info,
    })
}

/// Pick the catalog result that best matches a library title (and year, when
/// known). Falls back to the first result so a slightly different title still
/// yields artwork rather than nothing.
pub fn best_match<'a>(metas: &'a [Meta], title: &str, year: Option<i64>) -> Option<&'a Meta> {
    let want = normalize_title(title);
    if want.is_empty() {
        return metas.first();
    }

    let by_exact = metas.iter().find(|m| normalize_title(&m.name) == want);
    if let Some(found) = by_exact {
        return Some(found);
    }

    let by_prefix = metas.iter().find(|m| {
        let name = normalize_title(&m.name);
        name.starts_with(&want) || want.starts_with(&name)
    });
    if let Some(found) = by_prefix {
        return Some(found);
    }

    if let Some(year) = year {
        if let Some(found) = metas.iter().find(|m| meta_year(m) == Some(year)) {
            return Some(found);
        }
    }

    metas.first()
}

fn meta_year(meta: &Meta) -> Option<i64> {
    let info = meta.release_info.as_deref()?;
    let digits: String = info.chars().take_while(char::is_ascii_digit).collect();
    digits.parse::<i64>().ok()
}

pub fn normalize_title(title: &str) -> String {
    title
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn encode_query(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            b' ' => out.push_str("%20"),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn normalizes_manifest_urls_and_trailing_slashes() {
        assert_eq!(
            normalize_base("https://torrentio.strem.fun/manifest.json"),
            "https://torrentio.strem.fun"
        );
        assert_eq!(normalize_base("https://a.example/"), "https://a.example");
        assert_eq!(normalize_base("https://a.example"), "https://a.example");
    }

    #[test]
    fn parses_info_hash_and_name() {
        let json = json!({
            "streams": [
                { "name": "TorrentIO 1080p", "infoHash": "ABCDEF0123456789" }
            ]
        });

        let entries = parse_stream_response(&json).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].info_hash.as_deref(), Some("abcdef0123456789"));
        assert_eq!(entries[0].url, None);
        assert!(entries[0].is_torrent());
        assert_eq!(entries[0].quality.as_deref(), Some("1080p"));
    }

    #[test]
    fn captures_title_description_and_derives_quality() {
        let json = json!({
            "streams": [
                { "name": "Torrentio", "title": "Movie.2160p.WEB-DL.HEVC.DDP5.1.15.5 GB", "infoHash": "ABCDEF0123456789" }
            ]
        });

        let entries = parse_stream_response(&json).unwrap();
        assert_eq!(entries[0].name.as_deref(), Some("Torrentio"));
        assert_eq!(
            entries[0].description.as_deref(),
            Some("Movie.2160p.WEB-DL.HEVC.DDP5.1.15.5 GB")
        );
        // Quality is recovered from `title` even though `name` lacks it.
        assert_eq!(entries[0].quality.as_deref(), Some("4K"));
    }

    #[test]
    fn parses_direct_url() {
        let json = json!({
            "streams": [
                { "name": "HTTP Stream", "url": "https://cdn.example/video.mp4" }
            ]
        });

        let entries = parse_stream_response(&json).unwrap();
        assert!(entries[0].is_direct());
        assert_eq!(entries[0].url.as_deref(), Some("https://cdn.example/video.mp4"));
    }

    #[test]
    fn manifest_finds_searchable_catalog() {
        let json = json!({
            "catalogs": [
                { "type": "series", "id": "top", "extra": [{ "name": "search" }] },
                { "type": "movie", "id": "top", "extra": [{ "name": "genre" }, { "name": "search" }] },
                { "type": "movie", "id": "nosearch", "extra": [{ "name": "skip" }] }
            ]
        });

        assert_eq!(parse_search_catalog(&json, "movie").as_deref(), Some("top"));
        assert_eq!(parse_search_catalog(&json, "series").as_deref(), Some("top"));
        assert_eq!(parse_search_catalog(&json, "channel"), None);
    }

    #[test]
    fn parses_meta_list_and_detail() {
        let list = json!({
            "metas": [
                { "id": "tt0137523", "type": "movie", "name": "Fight Club", "releaseInfo": "1999", "poster": "https://img/p.jpg" }
            ]
        });
        let metas = parse_meta_list(&list).unwrap();
        assert_eq!(metas[0].id, "tt0137523");
        assert_eq!(metas[0].name, "Fight Club");

        let detail = json!({
            "meta": { "id": "tt0137523", "type": "movie", "name": "Fight Club", "poster": "https://img/p.jpg", "background": "https://img/b.jpg" }
        });
        let meta = parse_meta_response(&detail, "movie").unwrap();
        assert_eq!(meta.poster.as_deref(), Some("https://img/p.jpg"));
        assert_eq!(meta.background.as_deref(), Some("https://img/b.jpg"));
    }

    #[test]
    fn meta_falls_back_background_to_poster() {
        let detail = json!({ "meta": { "id": "x", "name": "X", "poster": "https://img/p.jpg" } });
        let meta = parse_meta_response(&detail, "movie").unwrap();
        assert_eq!(meta.background.as_deref(), Some("https://img/p.jpg"));
    }

    #[test]
    fn best_match_prefers_exact_then_year() {
        let metas = vec![
            Meta { id: "1".into(), meta_type: "movie".into(), name: "The Matrix Reloaded".into(), poster: None, background: None, release_info: Some("2003".into()) },
            Meta { id: "2".into(), meta_type: "movie".into(), name: "The Matrix".into(), poster: None, background: None, release_info: Some("1999".into()) },
        ];
        assert_eq!(best_match(&metas, "The Matrix", None).unwrap().id, "2");
        assert_eq!(best_match(&metas, "the  matrix", Some(1999)).unwrap().id, "2");

        let only = vec![
            Meta { id: "a".into(), meta_type: "movie".into(), name: "Something Else".into(), poster: None, background: None, release_info: Some("2001".into()) },
        ];
        assert_eq!(best_match(&only, "Unmatched", None).unwrap().id, "a");
        assert!(best_match(&[], "Anything", None).is_none());
    }

    #[test]
    fn query_encoding_matches_url_rules() {
        assert_eq!(encode_query("the matrix"), "the%20matrix");
        assert_eq!(encode_query("Amélie"), "Am%C3%A9lie");
    }
}
