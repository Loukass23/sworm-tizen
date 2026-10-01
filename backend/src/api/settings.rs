//! Read-only provider/source summary for the Settings room.

use axum::extract::State;
use axum::Json;
use serde_json::{json, Value};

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
            json!({ "url": base, "host": host })
        })
        .collect();

    Json(json!({
        "addons": addons,
        "torbox_configured": settings.torbox_api_key.is_some(),
    }))
}
