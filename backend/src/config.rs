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
}

impl Config {
    pub fn from_env() -> Self {
        Self {
            bind: std::env::var("SWORMHARBOR_BIND").unwrap_or_else(|_| "0.0.0.0:8080".to_owned()),
            media_root: env_path("SWORMHARBOR_MEDIA_ROOT", "/data/media"),
            db_path: env_path("SWORMHARBOR_DB_PATH", "swormharbor.db"),
            client_dist: env_path("SWORMHARBOR_CLIENT_DIST", "/app/public"),
            rescan_interval: Duration::from_secs(
                std::env::var("SWORMHARBOR_RESCAN_INTERVAL")
                    .ok()
                    .and_then(|v| v.parse::<u64>().ok())
                    .unwrap_or(60),
            ),
            ffprobe: std::env::var("SWORMHARBOR_FFPROBE").ok().and_then(|raw| {
                let v = raw.trim();
                if v.is_empty() || v == "0" {
                    None
                } else if v == "1" {
                    Some("ffprobe".to_owned())
                } else {
                    Some(v.to_owned())
                }
            }),
            public_url: std::env::var("SWORMHARBOR_PUBLIC_URL")
                .ok()
                .filter(|v| !v.trim().is_empty()),
            simkl_client_id: std::env::var("SIMKL_CLIENT_ID")
                .ok()
                .filter(|v| !v.trim().is_empty()),
        }
    }
}

fn env_path(key: &str, default: &str) -> PathBuf {
    std::env::var(key).unwrap_or_else(|_| default.to_owned()).into()
}
