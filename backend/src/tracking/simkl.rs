//! Simkl (https://simkl.com) tracking provider.

use async_trait::async_trait;
use serde_json::{json, Map, Value};

use super::{
    access_token, get_setting_in, set_setting_in, Scrobble, TrackingProvider, WatchItem,
};
use crate::db::Database;

const SIMKL_API: &str = "https://api.simkl.com";

fn key_user_name() -> &'static str {
    "simkl_user_name"
}
fn key_pending_code() -> &'static str {
    "simkl_pending_code"
}

/// The device-code payload handed to the UI after starting the PIN flow.
#[derive(Debug, Clone, serde::Serialize)]
pub struct PinStart {
    pub user_code: String,
    pub verification_url: String,
    pub expires_in: u64,
    pub interval: u64,
}

/// A Simkl HTTP client. The `client_id` gates the whole feature.
#[derive(Clone)]
pub struct Simkl {
    http: reqwest::Client,
    client_id: Option<String>,
    base_url: String,
}

impl Simkl {
    pub fn new(http: reqwest::Client, client_id: Option<String>) -> Self {
        Self {
            http,
            client_id,
            base_url: SIMKL_API.to_owned(),
        }
    }

    /// Base URL override, kept for tests that exercise the HTTP surface.
    #[cfg(test)]
    #[allow(dead_code)]
    pub fn with_base(http: reqwest::Client, client_id: Option<String>, base_url: &str) -> Self {
        Self {
            http,
            client_id,
            base_url: base_url.to_owned(),
        }
    }

    fn key_id(&self) -> Result<&str, String> {
        self.client_id
            .as_deref()
            .ok_or_else(|| "simkl client id not configured".to_owned())
    }

    fn headers(&self, token: Option<&str>) -> Result<Vec<(&'static str, String)>, String> {
        let mut headers = vec![("simkl-api-key", self.key_id()?.to_owned())];
        if let Some(token) = token {
            headers.push(("Authorization", format!("Bearer {token}")));
        }
        Ok(headers)
    }

    async fn get(&self, path: &str, token: Option<&str>) -> Result<Value, String> {
        let url = format!("{}{path}", self.base_url);
        let mut request = self.http.get(&url);
        for (name, value) in self.headers(token)? {
            request = request.header(name, value);
        }
        let response = request
            .send()
            .await
            .map_err(|e| format!("simkl get {path}: {e}"))?;
        let status = response.status();
        let body: Value = response
            .json()
            .await
            .map_err(|e| format!("simkl parse {path}: {e}"))?;
        if !status.is_success() {
            return Err(format!("simkl {path} -> {status}: {body}"));
        }
        Ok(body)
    }

    async fn post(&self, path: &str, token: &str, body: Value) -> Result<Value, String> {
        let url = format!("{}{path}", self.base_url);
        let mut request = self.http.post(&url).json(&body);
        for (name, value) in self.headers(Some(token))? {
            request = request.header(name, value);
        }
        let response = request
            .send()
            .await
            .map_err(|e| format!("simkl post {path}: {e}"))?;
        let status = response.status();
        let body: Value = response
            .json()
            .await
            .map_err(|e| format!("simkl parse {path}: {e}"))?;
        if !status.is_success() {
            return Err(format!("simkl {path} -> {status}: {body}"));
        }
        Ok(body)
    }

    /// Begin the OAuth device-code flow. Returns the code the user enters at
    /// `verification_url`, and stores the pending code for later polling.
    async fn start_pin(&self, db: &Database) -> Result<PinStart, String> {
        let body = self.get("/oauth/pin", None).await?;
        let user_code = body["user_code"]
            .as_str()
            .ok_or_else(|| format!("simkl pin missing user_code: {body}"))?
            .to_owned();
        let verification_url = body["verification_url"]
            .as_str()
            .unwrap_or("https://simkl.com/apps/pin/")
            .to_owned();
        let expires_in = body["expires_in"].as_u64().unwrap_or(3600);
        let interval = body["interval"].as_u64().unwrap_or(5);

        let conn = db.lock().await;
        set_setting_in(&conn, key_pending_code(), &user_code)?;

        Ok(PinStart {
            user_code,
            verification_url,
            expires_in,
            interval,
        })
    }

    /// Poll the device-code endpoint once. Returns `Ok(Some(token))` once the
    /// user has authorized, `Ok(None)` while still pending.
    async fn poll_pin(&self, db: &Database) -> Result<Option<String>, String> {
        let pending: Option<String> = {
            let conn = db.lock().await;
            get_setting_in(&conn, key_pending_code())?
        };
        let Some(code) = pending else {
            return Err("no pending simkl code".to_owned());
        };

        let body = self.get(&format!("/oauth/pin/{code}"), None).await?;
        match body["result"].as_str() {
            Some("OK") => {
                let token = body["access_token"]
                    .as_str()
                    .ok_or_else(|| format!("simkl poll missing access_token: {body}"))?
                    .to_owned();
                let user = self.whoami(&token).await.unwrap_or_default();
                let conn = db.lock().await;
                set_setting_in(&conn, &simkl_token_key(), &token)?;
                if !user.is_empty() {
                    set_setting_in(&conn, key_user_name(), &user)?;
                }
                Ok(Some(token))
            }
            _ => Ok(None),
        }
    }

    async fn whoami(&self, token: &str) -> Result<String, String> {
        let body = self.get("/users/settings", Some(token)).await?;
        Ok(body
            .get("user")
            .and_then(|u| u.get("name"))
            .and_then(|n| n.as_str())
            .unwrap_or_default()
            .to_owned())
    }

    /// Send a scrobble (start / pause / stop). `progress` is 0–100.
    async fn send_scrobble(
        &self,
        token: &str,
        action: &str,
        imdb_id: &str,
        media_type: &str,
        season: Option<i64>,
        episode: Option<i64>,
        progress: f64,
    ) -> Result<(), String> {
        let body = scrobble_body(imdb_id, media_type, season, episode, progress);
        let _ = self.post(&format!("/scrobble/{action}"), token, body).await?;
        Ok(())
    }

    /// Fetch the user's watchlist (movies + shows + anime), normalized to a flat
    /// list of `{ imdb_id, media_type, name, poster_url }`.
    async fn fetch_watchlist(&self, token: &str) -> Result<Vec<Value>, String> {
        let body = self.get("/sync/watchlist", Some(token)).await?;
        Ok(parse_watchlist(&body))
    }

    /// Add or remove an item from a Simkl list (`add-to-list` / `remove-from-list`).
    async fn send_list(&self, token: &str, action: &str, item: &WatchItem) -> Result<(), String> {
        let body = sync_body(item);
        let _ = self.post(&format!("/sync/{action}"), token, body).await?;
        Ok(())
    }
}

/// The token key Simkl stores its access token under (`simkl_access_token`).
fn simkl_token_key() -> String {
    format!("{}_access_token", Simkl::ID)
}

impl Simkl {
    const ID: &'static str = "simkl";
}

#[async_trait]
impl TrackingProvider for Simkl {
    fn id(&self) -> &'static str {
        Self::ID
    }

    fn label(&self) -> String {
        "Simkl".to_owned()
    }

    fn configured(&self) -> bool {
        self.client_id.is_some()
    }

    async fn status(&self, db: &Database) -> Value {
        let (token, user) = {
            let conn = db.lock().await;
            (
                get_setting_in(&conn, &simkl_token_key()).unwrap_or(None),
                get_setting_in(&conn, key_user_name()).unwrap_or(None),
            )
        };
        json!({
            "provider": self.id(),
            "label": self.label(),
            "configured": self.configured(),
            "connected": token.is_some(),
            "user": user,
        })
    }

    async fn connect(&self, db: &Database) -> Result<Value, String> {
        let pin = self.start_pin(db).await?;
        Ok(json!(pin))
    }

    async fn poll(&self, db: &Database) -> Result<bool, String> {
        Ok(self.poll_pin(db).await?.is_some())
    }

    async fn disconnect(&self, db: &Database) {
        let conn = db.lock().await;
        let _ = conn.execute(
            "DELETE FROM provider_settings WHERE key IN (?1, ?2, ?3)",
            [
                simkl_token_key(),
                key_user_name().to_owned(),
                key_pending_code().to_owned(),
            ],
        );
    }

    async fn scrobble(&self, db: &Database, scrobble: &Scrobble) -> Result<(), String> {
        let Some(token) = access_token(db, self.id()).await else {
            return Err("simkl not connected".to_owned());
        };
        self.send_scrobble(
            &token,
            &scrobble.action,
            &scrobble.imdb_id,
            &scrobble.media_type,
            scrobble.season,
            scrobble.episode,
            scrobble.progress,
        )
        .await
    }

    async fn watchlist(&self, db: &Database, _limit: usize) -> Result<Vec<Value>, String> {
        let Some(token) = access_token(db, self.id()).await else {
            return Ok(Vec::new());
        };
        self.fetch_watchlist(&token).await
    }

    async fn add_to_watchlist(&self, db: &Database, item: &WatchItem) -> Result<(), String> {
        let Some(token) = access_token(db, self.id()).await else {
            return Ok(());
        };
        self.send_list(&token, "add-to-list", item).await
    }

    async fn remove_from_watchlist(&self, db: &Database, item: &WatchItem) -> Result<(), String> {
        let Some(token) = access_token(db, self.id()).await else {
            return Ok(());
        };
        self.send_list(&token, "remove-from-list", item).await
    }

    async fn mark_watched(
        &self,
        db: &Database,
        item: &WatchItem,
        watched: bool,
    ) -> Result<(), String> {
        let Some(token) = access_token(db, self.id()).await else {
            return Ok(());
        };
        let path = if watched { "history" } else { "history/remove" };
        let _ = self
            .post(&format!("/sync/{path}"), &token, sync_body(item))
            .await?;
        Ok(())
    }
}

/// Build a Simkl scrobble body for a movie or show episode.
fn scrobble_body(
    imdb_id: &str,
    media_type: &str,
    season: Option<i64>,
    episode: Option<i64>,
    progress: f64,
) -> Value {
    if media_type == "series" {
        json!({
            "show": { "ids": { "imdb": imdb_id } },
            "episode": { "season": season.unwrap_or(1), "number": episode.unwrap_or(1) },
            "progress": progress,
        })
    } else {
        json!({
            "movie": { "ids": { "imdb": imdb_id } },
            "progress": progress,
        })
    }
}

/// The Simkl list/history key for a media type (`movies` / `shows`).
fn sync_key(media_type: &str) -> &'static str {
    match media_type {
        "series" | "anime" | "show" | "tv" => "shows",
        _ => "movies",
    }
}

/// Build a `/sync/*` mutation body: `{ movies: [{ ids: { imdb } }] }`.
fn sync_body(item: &WatchItem) -> Value {
    let mut map = Map::new();
    map.insert(
        sync_key(&item.media_type).to_owned(),
        json!([{ "ids": { "imdb": item.imdb_id } }]),
    );
    Value::Object(map)
}

/// Flatten Simkl's `sync/watchlist` (`{ movies, shows, anime }`) into a uniform
/// item list, dropping entries without an IMDb id.
fn parse_watchlist(body: &Value) -> Vec<Value> {
    let mut out = Vec::new();
    for (kind, media_type) in [("movies", "movie"), ("shows", "series"), ("anime", "series")] {
        let Some(items) = body.get(kind).and_then(|v| v.as_array()) else {
            continue;
        };
        for item in items {
            let meta = item
                .get("show")
                .or_else(|| item.get("movie"))
                .or_else(|| item.get("anime"));
            let Some(meta) = meta else { continue };
            let Some(imdb_id) = meta.get("ids").and_then(|i| i.get("imdb")).and_then(|v| v.as_str())
            else {
                continue;
            };
            let name = meta
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or(imdb_id);
            let poster = meta
                .get("poster")
                .and_then(|v| v.as_str())
                .map(str::to_owned);
            out.push(json!({
                "imdb_id": imdb_id,
                "media_type": media_type,
                "name": name,
                "poster_url": poster,
            }));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrobble_body_movie_and_episode() {
        let movie = scrobble_body("tt0133093", "movie", None, None, 42.0);
        assert_eq!(movie["movie"]["ids"]["imdb"], "tt0133093");
        assert_eq!(movie["progress"], 42.0);
        assert!(movie.get("episode").is_none());

        let ep = scrobble_body("tt0903747", "series", Some(1), Some(3), 80.0);
        assert_eq!(ep["show"]["ids"]["imdb"], "tt0903747");
        assert_eq!(ep["episode"]["season"], 1);
        assert_eq!(ep["episode"]["number"], 3);
        assert_eq!(ep["progress"], 80.0);
    }

    #[test]
    fn watchlist_flattens_movies_and_shows() {
        let body = json!({
            "movies": [
                { "movie": { "ids": { "imdb": "tt0133093" }, "title": "The Matrix", "poster": "https://p.jpg" } },
                { "movie": { "ids": {}, "title": "NoImdb" } }
            ],
            "shows": [
                { "show": { "ids": { "imdb": "tt0903747" }, "title": "Breaking Bad", "poster": null } }
            ]
        });
        let items = parse_watchlist(&body);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["imdb_id"], "tt0133093");
        assert_eq!(items[0]["media_type"], "movie");
        assert_eq!(items[1]["media_type"], "series");
        assert_eq!(items[1]["name"], "Breaking Bad");
    }

    #[test]
    fn sync_body_keys_by_media_type() {
        let movie = WatchItem {
            imdb_id: "tt0133093".into(),
            media_type: "movie".into(),
            title: "The Matrix".into(),
            year: Some(1999),
            season: None,
            episode: None,
        };
        let body = sync_body(&movie);
        assert_eq!(body["movies"][0]["ids"]["imdb"], "tt0133093");
        assert!(body.get("shows").is_none());

        let show = WatchItem {
            media_type: "series".into(),
            ..movie
        };
        assert_eq!(sync_body(&show)["shows"][0]["ids"]["imdb"], "tt0133093");
    }
}
