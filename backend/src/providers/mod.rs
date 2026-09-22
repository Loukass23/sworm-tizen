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
pub mod torbox;

pub use anime::{AnimeMetadata, AnimeResolver, MetadataCache};
pub use stremio::StremioAddon;
pub use torbox::TorBox;

use std::sync::Arc;

use async_trait::async_trait;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::Value;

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
    pub quality: Option<String>,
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
    NotFound,
}

impl std::fmt::Display for ProviderError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ProviderError::Http(m) => write!(f, "http: {m}"),
            ProviderError::Parse(m) => write!(f, "parse: {m}"),
            ProviderError::Config(m) => write!(f, "config: {m}"),
            ProviderError::Debrid(m) => write!(f, "debrid: {m}"),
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
        if !response.status().is_success() {
            return Err(ProviderError::Http(format!(
                "GET {url} -> {}",
                response.status()
            )));
        }
        response
            .json::<Value>()
            .await
            .map_err(|e| ProviderError::Parse(e.to_string()))
    }

    async fn post_json(&self, url: &str, token: Option<&str>, body: &Value) -> ProviderResult<Value> {
        let mut request = self.client.post(url).json(body);
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        let response = request.send().await?;
        if !response.status().is_success() {
            return Err(ProviderError::Http(format!(
                "POST {url} -> {}",
                response.status()
            )));
        }
        response
            .json::<Value>()
            .await
            .map_err(|e| ProviderError::Parse(e.to_string()))
    }
}

/// A stream source. Implementations resolve a target into candidate entries.
#[async_trait]
pub trait Provider: Send + Sync {
    fn id(&self) -> &'static str;
    async fn resolve_stream(&self, target_id: &str, media_type: &str) -> ProviderResult<Vec<StreamEntry>>;
}

/// A debrid service. Exchanges a torrent/magnet entry for a direct URL.
#[async_trait]
pub trait DebridProvider: Send + Sync {
    fn id(&self) -> &'static str;
    async fn resolve(&self, entry: &StreamEntry) -> ProviderResult<String>;
}

/// Orchestrates providers + debrid into a single resolve call.
pub struct Resolver {
    providers: Vec<Arc<dyn Provider>>,
    debrid: Arc<dyn DebridProvider>,
}

impl Resolver {
    pub fn new(providers: Vec<Arc<dyn Provider>>, debrid: Arc<dyn DebridProvider>) -> Self {
        Self { providers, debrid }
    }

    pub async fn resolve(&self, target_id: &str, media_type: &str) -> ProviderResult<Vec<ResolvedStream>> {
        let mut out = Vec::new();

        for provider in &self.providers {
            let entries = match provider.resolve_stream(target_id, media_type).await {
                Ok(entries) => entries,
                Err(error) => {
                    tracing::warn!(provider = provider.id(), "resolve failed: {error}");
                    continue;
                }
            };

            for entry in entries {
                if entry.is_direct() {
                    out.push(ResolvedStream {
                        url: entry.url.clone().expect("direct entry has a url"),
                        name: entry.name.clone(),
                        quality: entry.quality.clone(),
                        via: provider.id().to_owned(),
                    });
                    continue;
                }

                if entry.is_torrent() {
                    match self.debrid.resolve(&entry).await {
                        Ok(url) => out.push(ResolvedStream {
                            url,
                            name: entry.name.clone(),
                            quality: entry.quality.clone(),
                            via: self.debrid.id().to_owned(),
                        }),
                        Err(error) => tracing::warn!("debrid resolve failed: {error}"),
                    }
                }
            }
        }

        Ok(out)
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

fn split_addons(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .collect()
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
}
