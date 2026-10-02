//! Pluggable provider engine.
//!
//! Providers are split into two roles:
//!
//! * [`Provider`] — a stream *source*. Given a target id + media type, it
//!   returns candidate [`StreamEntry`]s. A Stremio addon is the canonical
//!   implementation, which naturally unlocks AIOStreams and other addon
//!   protocol-compatible scrapers.
//! * [`DebridProvider`] — a *debrid* service. It exchanges a torrent/magnet
//!   [`StreamEntry`] for a direct, unthrottled HTTPS URL (TorBox).
//!
//! [`Resolver`] orchestrates the pipeline: direct HTTP entries pass through,
//! torrent entries are routed through the debrid provider.

pub mod anime;
pub mod stremio;
pub mod streams;
pub mod tmdb;
pub mod torbox;
pub mod tvdb;

pub use anime::{AnimeMetadata, AnimeResolver, MetadataCache};
pub use stremio::StremioAddon;
pub use streams::{
    build_target_id, debrid_slugs, lookup_imdb_id, rank_entries, resolve_candidates_with_trust,
    resolve_query, resolve_target, resolve_target_with_trust, score_options, trust_options,
    StreamQuery, DEFAULT_META_ADDON,
};
pub use torbox::TorBox;

use std::sync::Arc;

use async_trait::async_trait;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use swormharbor_rank_wasm::types::{ScoreOptions, TrustOptions};

use crate::db::Database;

/// A single stream candidate produced by a provider.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreamEntry {
    /// Direct HTTP(S) URL, when the source already exposes one.
    pub url: Option<String>,
    /// Bittorrent info hash (hex).
    pub info_hash: Option<String>,
    /// Magnet link.
    pub magnet: Option<String>,
    pub name: Option<String>,
    /// The full release description (Torrentio puts size/codec/audio tags in
    /// `title`), used for quality/size/codec ranking.
    pub description: Option<String>,
    pub quality: Option<String>,
    /// Identifier of the addon that produced this entry (e.g. `stremio`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub addon_id: Option<String>,
    /// Human-readable addon name (e.g. `Torrentio`), used by the ranker to apply
    /// addon-aware scoring and to report provenance back to the client.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub addon_name: Option<String>,
}

impl StreamEntry {
    pub fn is_direct(&self) -> bool {
        self.url
            .as_deref()
            .map(|u| u.starts_with("http"))
            .unwrap_or(false)
    }

    pub fn is_torrent(&self) -> bool {
        self.info_hash.is_some() || self.magnet.is_some()
    }
}

/// The final, playable stream handed back to the frontend.
#[derive(Debug, Clone, Serialize)]
pub struct ResolvedStream {
    pub url: String,
    pub name: Option<String>,
    /// Full release description, retained so ranking can read size/codec tags.
    pub description: Option<String>,
    pub quality: Option<String>,
    /// Which provider produced this URL (`stremio` for direct, `torbox` after debrid).
    pub via: String,
}

#[derive(Debug)]
pub enum ProviderError {
    Http(String),
    Parse(String),
    Config(String),
    Debrid(String),
    /// The upstream source is reachable but a resource is not ready yet
    /// (e.g. an uncached TorBox torrent still downloading). Maps to HTTP 504.
    Unavailable(String),
    NotFound,
}

impl std::fmt::Display for ProviderError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ProviderError::Http(m) => write!(f, "http: {m}"),
            ProviderError::Parse(m) => write!(f, "parse: {m}"),
            ProviderError::Config(m) => write!(f, "config: {m}"),
            ProviderError::Debrid(m) => write!(f, "debrid: {m}"),
            ProviderError::Unavailable(m) => write!(f, "unavailable: {m}"),
            ProviderError::NotFound => write!(f, "not found"),
        }
    }
}

impl std::error::Error for ProviderError {}

impl From<reqwest::Error> for ProviderError {
    fn from(error: reqwest::Error) -> Self {
        ProviderError::Http(error.to_string())
    }
}

pub type ProviderResult<T> = Result<T, ProviderError>;

/// Minimal HTTP abstraction so providers are testable without a live server.
#[async_trait]
pub trait HttpTransport: Send + Sync {
    async fn get_json(&self, url: &str, token: Option<&str>) -> ProviderResult<Value>;
    async fn post_json(&self, url: &str, token: Option<&str>, body: &Value) -> ProviderResult<Value>;

    /// POST a `multipart/form-data` form.
    ///
    /// TorBox's `createtorrent` endpoint exposes an optional torrent-file upload
    /// field, which makes FastAPI parse the request as `multipart/form-data`.
    /// JSON (or urlencoded) bodies are therefore rejected with a 400, so the
    /// magnet/seed payload must be dispatched as a multipart form.
    ///
    /// Defaulted to an error so transports that never submit a torrent (e.g.
    /// test doubles for other providers) do not have to implement it.
    async fn post_form(
        &self,
        url: &str,
        token: Option<&str>,
        form: &[(&str, String)],
    ) -> ProviderResult<Value> {
        let _ = (url, token, form);
        Err(ProviderError::Config("post_form not implemented".to_owned()))
    }
}

/// Production transport backed by `reqwest`.
pub struct ReqwestTransport {
    client: reqwest::Client,
}

impl ReqwestTransport {
    pub fn new(client: reqwest::Client) -> Self {
        Self { client }
    }
}

#[async_trait]
impl HttpTransport for ReqwestTransport {
    async fn get_json(&self, url: &str, token: Option<&str>) -> ProviderResult<Value> {
        let mut request = self.client.get(url);
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        let response = request.send().await?;
        parse_json_response(response, "GET", url).await
    }

    async fn post_json(&self, url: &str, token: Option<&str>, body: &Value) -> ProviderResult<Value> {
        let mut request = self.client.post(url).json(body);
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        let response = request.send().await?;
        parse_json_response(response, "POST", url).await
    }

    async fn post_form(
        &self,
        url: &str,
        token: Option<&str>,
        form: &[(&str, String)],
    ) -> ProviderResult<Value> {
        let mut multipart = reqwest::multipart::Form::new();
        for (key, value) in form {
            multipart = multipart.text((*key).to_owned(), value.clone());
        }

        let mut request = self.client.post(url).multipart(multipart);
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        let response = request.send().await?;
        parse_json_response(response, "POST", url).await
    }
}

/// Decode a JSON response, surfacing the upstream error message on non-2xx.
///
/// TorBox explains failures (e.g. `TORRENT_ALREADY_EXISTS`) in the JSON body of
/// a 400/409, so the body is inspected rather than discarded — the debrid
/// recovery path keys off that message to fall back to a hash lookup.
async fn parse_json_response(
    response: reqwest::Response,
    method: &str,
    url: &str,
) -> ProviderResult<Value> {
    let status = response.status();
    if status.is_success() {
        return response
            .json::<Value>()
            .await
            .map_err(|e| ProviderError::Parse(e.to_string()));
    }

    let body = response.text().await.unwrap_or_default();
    Err(provider_error_from_body(method, url, status, &body))
}

/// Turn a non-2xx response body into a provider error, preferring the
/// human-readable `detail`/`error` message TorBox supplies over a bare status.
fn provider_error_from_body(
    method: &str,
    url: &str,
    status: reqwest::StatusCode,
    body: &str,
) -> ProviderError {
    let detail = serde_json::from_str::<Value>(body).ok().and_then(|json| {
        json.get("detail")
            .or_else(|| json.get("error"))
            .and_then(|value| match value {
                Value::String(message) => Some(message.clone()),
                Value::Null => None,
                other => Some(other.to_string()),
            })
    });

    match detail {
        Some(detail) if !detail.is_empty() => ProviderError::Debrid(detail),
        _ => ProviderError::Http(format!("{method} {url} -> {status}")),
    }
}

/// A stream source. Implementations resolve a target into candidate entries.
#[async_trait]
pub trait Provider: Send + Sync {
    fn id(&self) -> &'static str;

    /// Human-readable provider name used for provenance and addon-aware
    /// ranking. Defaults to [`Provider::id`].
    fn label(&self) -> String {
        self.id().to_owned()
    }

    async fn resolve_stream(&self, target_id: &str, media_type: &str) -> ProviderResult<Vec<StreamEntry>>;
}

/// A debrid service. Exchanges a torrent/magnet entry for a direct URL.
#[async_trait]
pub trait DebridProvider: Send + Sync {
    fn id(&self) -> &'static str;
    async fn resolve(&self, entry: &StreamEntry) -> ProviderResult<String>;
}

/// How many of the best-ranked torrent candidates to attempt through debrid.
///
/// A single scrape (Torrentio) can return dozens of releases; debriding each
/// one — especially an uncached torrent that has to be polled — would make the
/// request pathologically slow. Only the most promising few are tried.
pub const MAX_DEBRID_ATTEMPTS: usize = 3;

/// Orchestrates providers + debrid into a single resolve call.
pub struct Resolver {
    providers: Vec<Arc<dyn Provider>>,
    debrid: Arc<dyn DebridProvider>,
}

impl Resolver {
    pub fn new(providers: Vec<Arc<dyn Provider>>, debrid: Arc<dyn DebridProvider>) -> Self {
        Self { providers, debrid }
    }

    /// Fan out to every provider concurrently and stamp each entry with its
    /// addon provenance (id + label) for addon-aware ranking.
    async fn fetch_entries(&self, target_id: &str, media_type: &str) -> Vec<StreamEntry> {
        if self.providers.is_empty() {
            return Vec::new();
        }

        let mut tasks = tokio::task::JoinSet::new();
        for provider in &self.providers {
            let provider = provider.clone();
            let target_id = target_id.to_owned();
            let media_type = media_type.to_owned();
            tasks.spawn(async move {
                let result = provider.resolve_stream(&target_id, &media_type).await;
                (provider.id(), provider.label(), result)
            });
        }

        let mut entries: Vec<StreamEntry> = Vec::new();
        while let Some(joined) = tasks.join_next().await {
            match joined {
                Ok((id, label, Ok(mut produced))) => {
                    for entry in &mut produced {
                        entry.addon_id.get_or_insert_with(|| id.to_owned());
                        entry.addon_name.get_or_insert_with(|| label.clone());
                    }
                    entries.append(&mut produced);
                }
                Ok((id, _, Err(error))) => {
                    tracing::warn!(provider = id, "resolve failed: {error}");
                }
                Err(join_error) => {
                    tracing::warn!("provider task failed: {join_error}");
                }
            }
        }
        entries
    }

    /// Resolve candidates with an explicit trust/score configuration, ranking
    /// them with the shared harbor-core engine (`swormharbor-rank-wasm`) and routing
    /// the best torrent candidates through debrid.
    pub async fn resolve_ranked(
        &self,
        target_id: &str,
        media_type: &str,
        trust_opts: &TrustOptions,
        score_opts: &ScoreOptions,
    ) -> ProviderResult<Vec<ResolvedStream>> {
        let entries = self.fetch_entries(target_id, media_type).await;
        let ranked = streams::rank_entries(entries, trust_opts, score_opts);

        let mut out: Vec<ResolvedStream> = Vec::new();
        let mut last_debrid_error: Option<ProviderError> = None;
        let mut debrid_attempts = 0usize;

        for entry in ranked {
            if entry.is_direct() {
                out.push(ResolvedStream {
                    url: entry.url.clone().expect("direct entry has a url"),
                    name: entry.name.clone(),
                    description: entry.description.clone(),
                    quality: entry.quality.clone(),
                    via: entry
                        .addon_name
                        .clone()
                        .filter(|name| !name.is_empty())
                        .unwrap_or_else(|| "stremio".to_owned()),
                });
            } else if entry.is_torrent() && debrid_attempts < MAX_DEBRID_ATTEMPTS {
                debrid_attempts += 1;
                match self.debrid.resolve(&entry).await {
                    Ok(url) => out.push(ResolvedStream {
                        url,
                        name: entry.name.clone(),
                        description: entry.description.clone(),
                        quality: entry.quality.clone(),
                        via: self.debrid.id().to_owned(),
                    }),
                    Err(error) => {
                        tracing::warn!("debrid resolve failed: {error}");
                        last_debrid_error = Some(error);
                    }
                }
            }
        }

        // Surface a hard debrid failure (e.g. a readiness timeout) only when it
        // left us with nothing playable; otherwise stay resilient.
        if out.is_empty()
            && let Some(error) = last_debrid_error
        {
            return Err(error);
        }

        Ok(out)
    }

    /// Resolve using the default trust/score configuration for `media_type`.
    pub async fn resolve(
        &self,
        target_id: &str,
        media_type: &str,
    ) -> ProviderResult<Vec<ResolvedStream>> {
        let trust_opts = streams::trust_options(media_type, None, None, None, None);
        let score_opts = streams::score_options(streams::debrid_slugs(self.debrid.id()));
        self.resolve_ranked(target_id, media_type, &trust_opts, &score_opts)
            .await
    }
}

/// Build a magnet URI from a bare info hash.
pub fn magnet_from_hash(info_hash: &str) -> String {
    format!("magnet:?xt=urn:btih:{}", info_hash.to_lowercase())
}

// ---------------------------------------------------------------------------
// Provider settings (SQLite-backed, with env fallback)
// ---------------------------------------------------------------------------

pub const SETTING_TORBOX_API_KEY: &str = "torbox_api_key";
pub const SETTING_STREMIO_ADDONS: &str = "stremio_addons";

#[derive(Debug, Clone, Default)]
pub struct ProviderSettings {
    pub torbox_api_key: Option<String>,
    pub stremio_addons: Vec<String>,
}

/// Load provider configuration. Database values win over environment variables
/// (the env acts as the bootstrap default; the DB is the runtime store).
pub async fn load_settings(db: &Database) -> ProviderSettings {
    let torbox_api_key = get_setting(db, SETTING_TORBOX_API_KEY)
        .await
        .or_else(|| std::env::var("TORBOX_API_KEY").ok().filter(|v| !v.is_empty()));

    let stremio_addons = get_setting(db, SETTING_STREMIO_ADDONS)
        .await
        .map(|raw| split_addons(&raw))
        .unwrap_or_else(|| split_addons(&std::env::var("STREMIO_ADDONS").unwrap_or_default()));

    ProviderSettings {
        torbox_api_key,
        stremio_addons,
    }
}

pub async fn set_setting(db: &Database, key: &str, value: &str) -> crate::error::AppResult<()> {
    let conn = db.lock().await;
    conn.execute(
        "INSERT INTO provider_settings (key, value, updated_at) VALUES (?1, ?2, ?3) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        rusqlite::params![key, value, crate::db::now_ms()],
    )?;
    Ok(())
}

async fn get_setting(db: &Database, key: &str) -> Option<String> {
    let conn = db.lock().await;
    conn.query_row(
        "SELECT value FROM provider_settings WHERE key = ?1",
        [key],
        |r| r.get::<_, String>(0),
    )
    .optional()
    .ok()
    .flatten()
}

/// Configured addon bases plus the default metadata addon (de-duplicated).
///
/// Metadata lookups (artwork + IMDb id resolution) need a `catalog`/`meta`
/// addon; stream-only addons such as Torrentio cannot satisfy them, so Cinemeta
/// is added as a fallback when the user has not configured one.
pub fn meta_addon_bases(configured: &[String]) -> Vec<String> {
    let mut bases = configured.to_vec();
    let has_default = bases.iter().any(|base| {
        base.trim()
            .trim_end_matches('/')
            .starts_with(streams::DEFAULT_META_ADDON)
    });
    if !has_default {
        bases.push(streams::DEFAULT_META_ADDON.to_owned());
    }
    bases
}

pub fn split_addons(raw: &str) -> Vec<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    // If stored as JSON array: ["url1", "url2"]
    if trimmed.starts_with('[') {
        if let Ok(urls) = serde_json::from_str::<Vec<String>>(trimmed) {
            return urls
                .into_iter()
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .collect();
        }
    }

    // Delimited URLs: URLs can contain commas, pipes, query parameters in their path
    // (e.g. Torrentio config: qualityfilter=scr,threed,cam,unknown,other%7Ctorbox=...).
    // An addon URL always begins with http:// or https://.
    // We locate each occurrence of "http://" or "https://".
    let mut starts = Vec::new();
    let mut i = 0;
    while i < trimmed.len() {
        let remainder = &trimmed[i..];
        if remainder.starts_with("https://") {
            starts.push(i);
            i += "https://".len();
        } else if remainder.starts_with("http://") {
            starts.push(i);
            i += "http://".len();
        } else {
            i += 1;
        }
    }

    if starts.is_empty() {
        return trimmed
            .split([',', '|', '\n', '\r'])
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
            .collect();
    }

    let mut urls = Vec::with_capacity(starts.len());
    for (idx, &start) in starts.iter().enumerate() {
        let end = if idx + 1 < starts.len() {
            starts[idx + 1]
        } else {
            trimmed.len()
        };
        let mut slice = trimmed[start..end].trim();
        while let Some(last) = slice.chars().last() {
            if last == ',' || last == '|' || last.is_whitespace() {
                slice = &slice[..slice.len() - last.len_utf8()];
            } else {
                break;
            }
        }
        let clean = slice.trim();
        if !clean.is_empty() {
            urls.push(clean.to_owned());
        }
    }
    urls
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct MockDebrid;

    #[async_trait]
    impl DebridProvider for MockDebrid {
        fn id(&self) -> &'static str {
            "mock-debrid"
        }

        async fn resolve(&self, entry: &StreamEntry) -> ProviderResult<String> {
            let hash = entry.info_hash.clone().ok_or(ProviderError::Config("no hash".into()))?;
            Ok(format!("https://mock-debrid.example/dl/{hash}"))
        }
    }

    struct MockStremioTransport;

    #[async_trait]
    impl HttpTransport for MockStremioTransport {
        async fn get_json(&self, _url: &str, _token: Option<&str>) -> ProviderResult<Value> {
            Ok(json!({
                "streams": [
                    { "name": "TorrentIO 1080p", "infoHash": "0123456789ABCDEF0123456789ABCDEF01234567" }
                ]
            }))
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

    #[tokio::test]
    async fn stremio_info_hash_routes_through_debrid_to_direct_url() {
        let addon = stremio::StremioAddon::new("https://addon.example", Arc::new(MockStremioTransport));
        let resolver = Resolver::new(vec![Arc::new(addon)], Arc::new(MockDebrid));

        let streams = resolver.resolve("tt1234567", "movie").await.unwrap();

        assert_eq!(streams.len(), 1);
        assert_eq!(
            streams[0].url,
            "https://mock-debrid.example/dl/0123456789abcdef0123456789abcdef01234567"
        );
        assert_eq!(streams[0].via, "mock-debrid");
    }

    #[test]
    fn magnet_from_hash_lowercases_and_prefixes() {
        assert_eq!(
            magnet_from_hash("ABC123"),
            "magnet:?xt=urn:btih:abc123"
        );
    }

    #[test]
    fn provider_error_from_body_surfaces_torbox_message() {
        let already = r#"{"success":false,"error":"TORRENT_ALREADY_EXISTS","detail":"Torrent already exists in your downloads"}"#;
        let error = provider_error_from_body(
            "POST",
            "https://api.torbox.app/v1/api/torrents/createtorrent",
            reqwest::StatusCode::BAD_REQUEST,
            already,
        );
        match error {
            ProviderError::Debrid(detail) => {
                assert!(
                    detail.to_lowercase().contains("already"),
                    "recovery path keys off this message, got {detail}"
                );
            }
            other => panic!("expected Debrid, got {other:?}"),
        }

        // A non-JSON body still yields a usable status-bearing error.
        let error = provider_error_from_body(
            "POST",
            "https://api.torbox.app/v1/api/torrents/createtorrent",
            reqwest::StatusCode::BAD_REQUEST,
            "<html>Bad Request</html>",
        );
        assert!(matches!(error, ProviderError::Http(_)), "got {error:?}");
    }

    #[test]
    fn meta_addon_bases_appends_default_when_absent() {
        let bases = meta_addon_bases(&["https://torrentio.strem.fun/manifest.json".to_owned()]);
        assert_eq!(bases.len(), 2);
        assert!(bases.iter().any(|b| b.contains("cinemeta")));
    }

    #[test]
    fn meta_addon_bases_does_not_duplicate_default() {
        let bases = meta_addon_bases(&[
            "https://torrentio.strem.fun/manifest.json".to_owned(),
            streams::DEFAULT_META_ADDON.to_owned(),
        ]);
        assert_eq!(bases.len(), 2);
    }

    #[test]
    fn meta_addon_bases_recognises_configured_cinemeta_manifest() {
        let bases = meta_addon_bases(&[format!("{}/manifest.json", streams::DEFAULT_META_ADDON)]);
        assert_eq!(bases.len(), 1);
    }

    #[test]
    fn split_addons_handles_json_array() {
        let json_str = r#"["https://torrentio.strem.fun/manifest.json", "https://mediafusion.elfhosted.com/manifest.json"]"#;
        let urls = split_addons(json_str);
        assert_eq!(urls.len(), 2);
        assert_eq!(urls[0], "https://torrentio.strem.fun/manifest.json");
        assert_eq!(urls[1], "https://mediafusion.elfhosted.com/manifest.json");
    }

    #[test]
    fn split_addons_preserves_internal_commas_and_pipes() {
        let raw = "https://torrentio.strem.fun/qualityfilter=scr,threed,cam,unknown,other%7Ctorbox=1649c0b4-f481-4982-9236-470cb410bfc3|https://mediafusion.elfhosted.com/D-FJ8Ak1wYSFG1k6Db14Z3plTkPNiiA6L4M_Bwe5uYVQ";
        let urls = split_addons(raw);
        assert_eq!(urls.len(), 2);
        assert_eq!(
            urls[0],
            "https://torrentio.strem.fun/qualityfilter=scr,threed,cam,unknown,other%7Ctorbox=1649c0b4-f481-4982-9236-470cb410bfc3"
        );
        assert_eq!(
            urls[1],
            "https://mediafusion.elfhosted.com/D-FJ8Ak1wYSFG1k6Db14Z3plTkPNiiA6L4M_Bwe5uYVQ"
        );
    }
}
