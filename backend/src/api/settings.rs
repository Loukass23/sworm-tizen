//! Provider/source summary and the client-preference sync store for the
//! Settings room.

use std::collections::BTreeMap;

use axum::extract::State;
use axum::Json;
use serde_json::{json, Value};

use crate::error::AppResult;
use crate::providers;
use crate::AppState;

/// `GET /api/v1/providers` — the configured stream sources, summarised for the
/// TV's Settings screen. Secrets are never returned; the TorBox key is reduced
/// to a boolean "configured" flag.
pub async fn sources(State(state): State<AppState>) -> Json<Value> {
    let settings = providers::load_settings(&state.db).await;

    let addons: Vec<Value> = settings
        .stremio_addons
        .iter()
        .map(|base| {
            let host = base
                .trim_start_matches("http://")
                .trim_start_matches("https://")
                .split('/')
                .next()
                .unwrap_or(base)
                .to_owned();
            let name = if host.contains("torrentio") {
                "Torrentio".to_string()
            } else if host.contains("mediafusion") {
                "MediaFusion".to_string()
            } else if host.contains("comet") {
                "Comet".to_string()
            } else if host.contains("aiostreams") {
                "AIOStreams".to_string()
            } else if host.contains("cinemeta") {
                "Cinemeta".to_string()
            } else {
                host.clone()
            };
            json!({ "url": base, "host": host, "name": name })
        })
        .collect();

    Json(json!({
        "addons": addons,
        "torbox_configured": settings.torbox_api_key.is_some(),
    }))
}

/// `GET /api/v1/settings` — the synced client preferences (theme preset, key
/// bindings, UI prefs). This is the store that lets themes and settings follow
/// every device pointed at the same SwormHarbor server.
pub async fn get_app_settings(State(state): State<AppState>) -> AppResult<Json<Value>> {
    let conn = state.db.lock().await;
    let mut stmt = conn.prepare("SELECT key, value FROM app_settings")?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;

    let mut settings = BTreeMap::new();
    for row in rows {
        let (key, value) = row?;
        settings.insert(key, value);
    }
    Ok(Json(json!({ "settings": settings })))
}

/// `PUT /api/v1/settings` — upsert one or more client preferences. Last writer
/// wins, which is sufficient for a single-user self-hosted server.
pub async fn put_app_settings(
    State(state): State<AppState>,
    Json(input): Json<BTreeMap<String, String>>,
) -> AppResult<Json<Value>> {
    let conn = state.db.lock().await;
    let now = crate::db::now_ms();
    for (key, value) in &input {
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at) VALUES (?1, ?2, ?3) \
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            rusqlite::params![key, value, now],
        )?;
    }
    Ok(Json(json!({ "settings": input })))
}
