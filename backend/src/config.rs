use std::path::PathBuf;
use std::time::Duration;

/// Runtime configuration, read once from the environment at boot.
#[derive(Debug, Clone)]
pub struct Config {
    /// Socket address to bind (`0.0.0.0:8080` by default).
    pub bind: String,
    /// Root directory that contains one sub-folder per library
    /// (`Movies`, `Series`, `Anime`).
    pub media_root: PathBuf,
    /// Path to the SQLite database file.
    pub db_path: PathBuf,
    /// Path to the compiled Vite client (`index.html` + assets).
    pub client_dist: PathBuf,    /// Interval between full re-scans (the watcher fallback).
    pub rescan_interval: Duration,
    /// Optional path/name of `ffprobe`, used to enrich duration/resolution.
    /// `None` disables probing (default; keeps startup latency near zero).
    pub ffprobe: Option<String>,
    /// Optional public base URL used when generating absolute URLs (Smart Hub
    /// preview `image_url`, etc.). Falls back to `http://localhost:8080`.
    pub public_url: Option<String>,
    /// Simkl OAuth application client id. When absent, tracking is disabled.
    pub simkl_client_id: Option<String>,
    /// Optional TMDB API v3 key.
    pub tmdb_api_key: Option<String>,
    /// Optional TVDB API key.
    pub tvdb_api_key: Option<String>,
    /// Optional Fanart.tv API key.
    pub fanart_api_key: Option<String>,
    /// Optional OMDb API key.
    pub omdb_api_key: Option<String>,
    /// Optional Anilist OAuth client id.
    pub anilist_client_id: Option<String>,
}

use std::collections::HashMap;

impl Config {
    pub fn from_env() -> Self {
        let dotenv = parse_dotenv();
        let get = |k: &str| std::env::var(k).ok().or_else(|| dotenv.get(k).cloned());

        Self {
            bind: get("SWORMHARBOR_BIND").unwrap_or_else(|| "0.0.0.0:8080".to_owned()),
            media_root: get("SWORMHARBOR_MEDIA_ROOT")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("/data/media")),
            db_path: get("SWORMHARBOR_DB_PATH")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("swormharbor.db")),
            client_dist: get("SWORMHARBOR_CLIENT_DIST")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("/app/public")),
            rescan_interval: Duration::from_secs(
                get("SWORMHARBOR_RESCAN_INTERVAL")
                    .and_then(|v| v.parse::<u64>().ok())
                    .unwrap_or(60),
            ),
            ffprobe: get("SWORMHARBOR_FFPROBE").and_then(|raw| {
                let v = raw.trim();
                if v.is_empty() || v == "0" {
                    None
                } else if v == "1" {
                    Some("ffprobe".to_owned())
                } else {
                    Some(v.to_owned())
                }
            }),
            public_url: get("SWORMHARBOR_PUBLIC_URL").filter(|v| !v.trim().is_empty()),
            simkl_client_id: get("SIMKL_CLIENT_ID").filter(|v| !v.trim().is_empty()),
            tmdb_api_key: get("TMDB_API_KEY").filter(|v| !v.trim().is_empty()),
            tvdb_api_key: get("TVDB_API_KEY").filter(|v| !v.trim().is_empty()),
            fanart_api_key: get("FANART_API_KEY").filter(|v| !v.trim().is_empty()),
            omdb_api_key: get("OMDB_API_KEY").filter(|v| !v.trim().is_empty()),
            anilist_client_id: get("ANILIST_CLIENT_ID").filter(|v| !v.trim().is_empty()),
        }
    }
}

fn parse_dotenv() -> HashMap<String, String> {
    let mut map = HashMap::new();
    for candidate in [".env", "../.env"] {
        if let Ok(content) = std::fs::read_to_string(candidate) {
            for line in content.lines() {
                let line = line.trim();
                if line.is_empty() || line.starts_with('#') {
                    continue;
                }
                if let Some((key, val)) = line.split_once('=') {
                    let key = key.trim();
                    let val = val.trim().trim_matches('"').trim_matches('\'');
                    if !key.is_empty() {
                        map.insert(key.to_owned(), val.to_owned());
                    }
                }
            }
            break;
        }
    }
    map
}
