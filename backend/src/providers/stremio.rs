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

pub struct StremioAddon {
    base_url: String,
    transport: Arc<dyn HttpTransport>,
}

impl StremioAddon {
    pub fn new(base_url: impl Into<String>, transport: Arc<dyn HttpTransport>) -> Self {
        let mut base = base_url.into();
        while base.ends_with('/') {
            base.pop();
        }
        Self {
            base_url: base,
            transport,
        }
    }

    fn stream_url(&self, media_type: &str, target_id: &str) -> String {
        format!("{}/stream/{}/{}.json", self.base_url, media_type, target_id)
    }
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

        let name = stream
            .get("name")
            .and_then(|v| v.as_str())
            .or_else(|| stream.get("title").and_then(|v| v.as_str()))
            .map(str::to_owned);

        let quality = name.as_deref().and_then(guess_quality);

        out.push(StreamEntry {
            url,
            info_hash,
            magnet,
            name,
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
}
