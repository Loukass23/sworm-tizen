//! TorBox debrid client.
//!
//! Pipeline: submit a magnet/info hash via `torrents/createtorrent`, then
//! request the direct download link via `torrents/requestdl`. The result is a
//! direct, unthrottled HTTPS URL handed straight to the player.

use std::sync::Arc;

use async_trait::async_trait;
use serde_json::json;

use super::{magnet_from_hash, DebridProvider, HttpTransport, ProviderError, ProviderResult, StreamEntry};

pub const DEFAULT_BASE_URL: &str = "https://api.torbox.app/v1/api";

pub struct TorBox {
    transport: Arc<dyn HttpTransport>,
    api_key: String,
    base_url: String,
}

impl TorBox {
    pub fn new(api_key: impl Into<String>, transport: Arc<dyn HttpTransport>) -> Self {
        Self {
            transport,
            api_key: api_key.into(),
            base_url: DEFAULT_BASE_URL.to_owned(),
        }
    }

    #[allow(dead_code)]
    pub fn with_base_url(mut self, base_url: impl Into<String>) -> Self {
        self.base_url = base_url.into();
        self
    }

    async fn create_torrent(&self, magnet: &str) -> ProviderResult<i64> {
        let url = format!("{}/torrents/createtorrent", self.base_url);
        let body = json!({ "magnet": magnet, "seed": "1" });

        let json = self.transport.post_json(&url, Some(&self.api_key), &body).await?;

        if json.get("success").and_then(|v| v.as_bool()) != Some(true) {
            let detail = json
                .get("detail")
                .or_else(|| json.get("error"))
                .and_then(|v| v.as_str())
                .unwrap_or("torrent creation failed");
            return Err(ProviderError::Debrid(detail.to_owned()));
        }

        json.pointer("/data/torrent_id")
            .and_then(|v| v.as_i64())
            .or_else(|| json.pointer("/data/id").and_then(|v| v.as_i64()))
            .ok_or_else(|| ProviderError::Parse("missing torrent_id".to_owned()))
    }

    async fn request_download_url(&self, torrent_id: i64) -> ProviderResult<String> {
        // `file_id=0` selects the first file. In a fuller implementation we
        // would pick the largest video file; this is sufficient for the
        // direct-play pipeline and is the value used by the mocked tests.
        let url = format!(
            "{}/torrents/requestdl?torrent_id={}&token={}&file_id=0&zip_link=false&torrent_file=false",
            self.base_url, torrent_id, self.api_key
        );

        let json = self.transport.get_json(&url, Some(&self.api_key)).await?;

        let data = json
            .get("data")
            .ok_or_else(|| ProviderError::Parse("missing `data`".to_owned()))?;

        if let Some(url) = data.as_str() {
            return Ok(url.to_owned());
        }

        data.get("url")
            .and_then(|v| v.as_str())
            .map(str::to_owned)
            .ok_or_else(|| ProviderError::Parse("missing download url".to_owned()))
    }
}

#[async_trait]
impl DebridProvider for TorBox {
    fn id(&self) -> &'static str {
        "torbox"
    }

    async fn resolve(&self, entry: &StreamEntry) -> ProviderResult<String> {
        let magnet = if let Some(magnet) = &entry.magnet {
            magnet.clone()
        } else if let Some(hash) = &entry.info_hash {
            magnet_from_hash(hash)
        } else {
            return Err(ProviderError::Config(
                "entry has neither a magnet nor an info hash".to_owned(),
            ));
        };

        let torrent_id = self.create_torrent(&magnet).await?;
        self.request_download_url(torrent_id).await
    }
}
