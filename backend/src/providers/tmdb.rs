//! The Movie Database (TMDB) v3 API client.
//!
//! Provides enriched metadata (cast, crew, ratings, backdrops) and IMDb -> TMDB ID mapping.
//! Responses are cached in SQLite (`tmdb_cache` and `tmdb_id_map`).

use std::time::Duration;

use rusqlite::params;
use serde_json::Value;

use crate::config::Config;
use crate::db::Database;

const TMDB_API_BASE: &str = "https://api.themoviedb.org/3";
const CACHE_TTL_MS: i64 = 7 * 24 * 60 * 60 * 1000; // 7 days

#[derive(Clone)]
pub struct TmdbClient {
    http: reqwest::Client,
    api_key: String,
    db: Database,
    base_url: String,
}

impl TmdbClient {
    pub fn new(http: reqwest::Client, api_key: String, db: Database) -> Self {
        Self {
            http,
            api_key,
            db,
            base_url: TMDB_API_BASE.to_owned(),
        }
    }

    #[cfg(test)]
    pub fn with_base(http: reqwest::Client, api_key: String, db: Database, base_url: &str) -> Self {
        Self {
            http,
            api_key,
            db,
            base_url: base_url.to_owned(),
        }
    }

    /// Resolve an IMDb ID (`tt...`) to `("movie" | "tv", tmdb_id)`.
    pub async fn find_by_imdb(&self, imdb_id: &str) -> Option<(String, u64)> {
        let now = crate::db::now_ms();

        // 1. Check tmdb_id_map in SQLite
        {
            let conn = self.db.lock().await;
            let cached: Option<String> = conn
                .query_row(
                    "SELECT target_id FROM tmdb_id_map WHERE source_id = ?1",
                    [imdb_id],
                    |r| r.get(0),
                )
                .ok();

            if let Some(target) = cached {
                if let Some((kind, id_str)) = target.split_once(':') {
                    if let Ok(id) = id_str.parse::<u64>() {
                        return Some((kind.to_owned(), id));
                    }
                }
            }
        }

        // 2. Query TMDB /find endpoint
        let url = format!(
            "{}/find/{}?api_key={}&external_source=imdb_id",
            self.base_url, imdb_id, self.api_key
        );

        let resp: Value = self
            .http
            .get(&url)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .ok()?
            .json()
            .await
            .ok()?;

        let mut hit: Option<(String, u64)> = None;

        if let Some(movies) = resp.get("movie_results").and_then(|v| v.as_array()) {
            if let Some(first) = movies.first().and_then(|m| m.get("id")).and_then(|id| id.as_u64()) {
                hit = Some(("movie".to_owned(), first));
            }
        }

        if hit.is_none() {
            if let Some(tv) = resp.get("tv_results").and_then(|v| v.as_array()) {
                if let Some(first) = tv.first().and_then(|t| t.get("id")).and_then(|id| id.as_u64()) {
                    hit = Some(("tv".to_owned(), first));
                }
            }
        }

        if let Some((ref kind, id)) = hit {
            let conn = self.db.lock().await;
            let target_str = format!("{kind}:{id}");
            let _ = conn.execute(
                "INSERT INTO tmdb_id_map (source_id, target_id, updated_at) VALUES (?1, ?2, ?3) \
                 ON CONFLICT(source_id) DO UPDATE SET target_id = excluded.target_id, updated_at = excluded.updated_at",
                params![imdb_id, target_str, now],
            );
        }

        hit
    }

    /// Fetch movie details with credits & external IDs.
    pub async fn movie_detail(&self, tmdb_id: u64) -> Option<Value> {
        self.cached_fetch(
            "movie",
            &tmdb_id.to_string(),
            &format!(
                "{}/movie/{}?api_key={}&append_to_response=credits,external_ids,release_dates",
                self.base_url, tmdb_id, self.api_key
            ),
        )
        .await
    }

    /// Fetch TV series details with credits & external IDs.
    pub async fn tv_detail(&self, tmdb_id: u64) -> Option<Value> {
        self.cached_fetch(
            "tv",
            &tmdb_id.to_string(),
            &format!(
                "{}/tv/{}?api_key={}&append_to_response=credits,external_ids,content_ratings",
                self.base_url, tmdb_id, self.api_key
            ),
        )
        .await
    }

    /// Fetch person details with credits.
    pub async fn person(&self, person_id: u64) -> Option<Value> {
        self.cached_fetch(
            "person",
            &person_id.to_string(),
            &format!(
                "{}/person/{}?api_key={}&append_to_response=combined_credits",
                self.base_url, person_id, self.api_key
            ),
        )
        .await
    }

    async fn cached_fetch(&self, endpoint: &str, query_key: &str, url: &str) -> Option<Value> {
        let now = crate::db::now_ms();

        // Check SQLite cache
        {
            let conn = self.db.lock().await;
            let cached: Option<(String, i64)> = conn
                .query_row(
                    "SELECT payload, cached_at FROM tmdb_cache WHERE endpoint = ?1 AND query_key = ?2",
                    params![endpoint, query_key],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .ok();

            if let Some((payload, cached_at)) = cached {
                if now - cached_at < CACHE_TTL_MS {
                    if let Ok(val) = serde_json::from_str::<Value>(&payload) {
                        return Some(val);
                    }
                }
            }
        }

        // Fetch from API
        let resp: Value = self
            .http
            .get(url)
            .timeout(Duration::from_secs(6))
            .send()
            .await
            .ok()?
            .json()
            .await
            .ok()?;

        // Store in cache
        {
            let conn = self.db.lock().await;
            let payload_str = serde_json::to_string(&resp).unwrap_or_default();
            let _ = conn.execute(
                "INSERT INTO tmdb_cache (endpoint, query_key, payload, cached_at) VALUES (?1, ?2, ?3, ?4) \
                 ON CONFLICT(endpoint, query_key) DO UPDATE SET payload = excluded.payload, cached_at = excluded.cached_at",
                params![endpoint, query_key, payload_str, now],
            );
        }

        Some(resp)
    }
}

/// Helper to get TMDB client if API key is configured.
pub async fn get_tmdb_client(state: &crate::AppState) -> Option<TmdbClient> {
    let key = tmdb_key(&state.db, &state.config).await?;
    Some(TmdbClient::new(state.http.clone(), key, state.db.clone()))
}

/// Resolve TMDB API key from database or config.
pub async fn tmdb_key(db: &Database, config: &Config) -> Option<String> {
    let conn = db.lock().await;
    let db_key = conn
        .query_row(
            "SELECT value FROM provider_settings WHERE key = 'tmdb_api_key'",
            [],
            |r| r.get::<_, String>(0),
        )
        .ok()
        .filter(|s| !s.trim().is_empty());

    db_key.or_else(|| config.tmdb_api_key.clone())
}
