//! The TVDB v4 API client.
//!
//! Provides canonical aired/DVD/absolute episode ordering and season metadata.
//! Uses JWT bearer token authentication, cached in `provider_settings` and `tvdb_episodes`.

use std::time::Duration;

use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::config::Config;
use crate::db::Database;

const TVDB_API_BASE: &str = "https://api4.thetvdb.com/v4";
const CACHE_TTL_MS: i64 = 7 * 24 * 60 * 60 * 1000; // 7 days

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TvdbEpisodeRecord {
    pub id: u64,
    pub name: Option<String>,
    pub season_number: i64,
    pub episode_number: i64,
    pub absolute_number: Option<i64>,
    pub aired: Option<String>,
    pub overview: Option<String>,
    pub image: Option<String>,
    pub runtime: Option<i64>,
}

#[derive(Clone)]
pub struct TvdbClient {
    http: reqwest::Client,
    api_key: Option<String>,
    jwt_token: Option<String>,
    db: Database,
    base_url: String,
}

impl TvdbClient {
    pub fn new(
        http: reqwest::Client,
        api_key: Option<String>,
        jwt_token: Option<String>,
        db: Database,
    ) -> Self {
        Self {
            http,
            api_key,
            jwt_token,
            db,
            base_url: TVDB_API_BASE.to_owned(),
        }
    }

    #[cfg(test)]
    pub fn with_base(
        http: reqwest::Client,
        api_key: Option<String>,
        jwt_token: Option<String>,
        db: Database,
        base_url: &str,
    ) -> Self {
        Self {
            http,
            api_key,
            jwt_token,
            db,
            base_url: base_url.to_owned(),
        }
    }

    /// Search TVDB by series name to find its TVDB ID.
    pub async fn search_series(&self, query: &str) -> Option<u64> {
        let token = self.ensure_jwt().await?;
        let url = format!("{}/search", self.base_url);

        let resp: Value = self
            .http
            .get(&url)
            .query(&[("query", query), ("type", "series")])
            .bearer_auth(&token)
            .timeout(Duration::from_secs(6))
            .send()
            .await
            .ok()?
            .json()
            .await
            .ok()?;

        let data = resp.get("data").and_then(|d| d.as_array())?;
        data.first()
            .and_then(|item| item.get("tvdb_id").or_else(|| item.get("id")))
            .and_then(|id| {
                if let Some(n) = id.as_u64() {
                    Some(n)
                } else {
                    id.as_str().and_then(|s| s.parse::<u64>().ok())
                }
            })
    }

    /// Fetch episodes in aired (default) order.
    pub async fn episodes_aired(&self, tvdb_id: u64) -> Option<Vec<TvdbEpisodeRecord>> {
        self.fetch_episodes(tvdb_id, "default").await
    }

    /// Fetch episodes in DVD order.
    pub async fn episodes_dvd(&self, tvdb_id: u64) -> Option<Vec<TvdbEpisodeRecord>> {
        self.fetch_episodes(tvdb_id, "dvd").await
    }

    /// Fetch episodes in absolute order (ideal for anime).
    pub async fn episodes_absolute(&self, tvdb_id: u64) -> Option<Vec<TvdbEpisodeRecord>> {
        self.fetch_episodes(tvdb_id, "absolute").await
    }

    async fn fetch_episodes(&self, tvdb_id: u64, order_type: &str) -> Option<Vec<TvdbEpisodeRecord>> {
        let now = crate::db::now_ms();

        // 1. Check SQLite cache
        {
            let conn = self.db.lock().await;
            let cached: Option<(String, i64)> = conn
                .query_row(
                    "SELECT payload, cached_at FROM tvdb_episodes WHERE tvdb_id = ?1 AND order_type = ?2",
                    params![tvdb_id as i64, order_type],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .ok();

            if let Some((payload, cached_at)) = cached {
                if now - cached_at < CACHE_TTL_MS {
                    if let Ok(records) = serde_json::from_str::<Vec<TvdbEpisodeRecord>>(&payload) {
                        return Some(records);
                    }
                }
            }
        }

        // 2. Fetch from TVDB API
        let token = self.ensure_jwt().await?;
        let url = format!("{}/series/{}/episodes/{}?page=0", self.base_url, tvdb_id, order_type);

        let resp: Value = self
            .http
            .get(&url)
            .bearer_auth(&token)
            .timeout(Duration::from_secs(8))
            .send()
            .await
            .ok()?
            .json()
            .await
            .ok()?;

        let episodes_val = resp
            .get("data")
            .and_then(|d| d.get("episodes"))
            .or_else(|| resp.get("data"))
            .and_then(|v| v.as_array())?;

        let mut list = Vec::new();
        for ep in episodes_val {
            let id = ep.get("id").and_then(|i| i.as_u64()).unwrap_or(0);
            let name = ep.get("name").and_then(|n| n.as_str()).map(|s| s.to_owned());
            let season_number = ep.get("seasonNumber").and_then(|s| s.as_i64()).unwrap_or(1);
            let episode_number = ep.get("number").and_then(|n| n.as_i64()).unwrap_or(1);
            let absolute_number = ep.get("absoluteNumber").and_then(|a| a.as_i64());
            let aired = ep.get("aired").and_then(|a| a.as_str()).map(|s| s.to_owned());
            let overview = ep.get("overview").and_then(|o| o.as_str()).map(|s| s.to_owned());
            let image = ep.get("image").and_then(|i| i.as_str()).map(|s| s.to_owned());
            let runtime = ep.get("runtime").and_then(|r| r.as_i64());

            list.push(TvdbEpisodeRecord {
                id,
                name,
                season_number,
                episode_number,
                absolute_number,
                aired,
                overview,
                image,
                runtime,
            });
        }

        // Cache result
        {
            let conn = self.db.lock().await;
            let payload_str = serde_json::to_string(&list).unwrap_or_default();
            let _ = conn.execute(
                "INSERT INTO tvdb_episodes (tvdb_id, order_type, payload, cached_at) VALUES (?1, ?2, ?3, ?4) \
                 ON CONFLICT(tvdb_id, order_type) DO UPDATE SET payload = excluded.payload, cached_at = excluded.cached_at",
                params![tvdb_id as i64, order_type, payload_str, now],
            );
        }

        Some(list)
    }

    async fn ensure_jwt(&self) -> Option<String> {
        if let Some(ref token) = self.jwt_token {
            if !token.trim().is_empty() {
                return Some(token.clone());
            }
        }

        let api_key = self.api_key.as_ref()?;
        let login_url = format!("{}/login", self.base_url);
        let body = serde_json::json!({ "apikey": api_key });

        let resp: Value = self
            .http
            .post(&login_url)
            .json(&body)
            .timeout(Duration::from_secs(6))
            .send()
            .await
            .ok()?
            .json()
            .await
            .ok()?;

        let token = resp
            .get("data")
            .and_then(|d| d.get("token"))
            .and_then(|t| t.as_str())?
            .to_owned();

        // Save JWT to provider_settings
        {
            let conn = self.db.lock().await;
            let now = crate::db::now_ms();
            let _ = conn.execute(
                "INSERT INTO provider_settings (key, value, updated_at) VALUES (?1, ?2, ?3) \
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                params!["tvdb_jwt_token", token, now],
            );
        }

        Some(token)
    }
}

/// Helper to get TVDB client if configured.
pub async fn get_tvdb_client(state: &crate::AppState) -> Option<TvdbClient> {
    let (key, jwt) = tvdb_credentials(&state.db, &state.config).await;
    if key.is_none() && jwt.is_none() {
        return None;
    }
    Some(TvdbClient::new(
        state.http.clone(),
        key,
        jwt,
        state.db.clone(),
    ))
}

pub async fn tvdb_credentials(db: &Database, config: &Config) -> (Option<String>, Option<String>) {
    let conn = db.lock().await;
    let key = conn
        .query_row(
            "SELECT value FROM provider_settings WHERE key = 'tvdb_api_key'",
            [],
            |r| r.get::<_, String>(0),
        )
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| config.tvdb_api_key.clone());

    let jwt = conn
        .query_row(
            "SELECT value FROM provider_settings WHERE key = 'tvdb_jwt_token'",
            [],
            |r| r.get::<_, String>(0),
        )
        .ok()
        .filter(|s| !s.trim().is_empty());

    (key, jwt)
}
