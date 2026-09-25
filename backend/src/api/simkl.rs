use axum::extract::{Query, State};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::simkl::{self, Simkl};
use crate::AppState;

fn client(state: &AppState) -> Simkl {
    Simkl::new(state.http.clone(), state.config.simkl_client_id.clone())
}

/// `GET /api/v1/simkl/status` — configured/connected/user, without exposing the token.
pub async fn status(State(state): State<AppState>) -> Json<Value> {
    Json(simkl::status(&client(&state), &state.db).await)
}

/// `POST /api/v1/simkl/connect` — start the OAuth device-code flow.
pub async fn connect(State(state): State<AppState>) -> AppResult<Json<Value>> {
    let simkl = client(&state);
    if !simkl.configured() {
        return Err(AppError::BadRequest(
            "Simkl is not configured (set SIMKL_CLIENT_ID)".to_owned(),
        ));
    }
    match simkl.start_pin(&state.db).await {
        Ok(pin) => Ok(Json(json!(pin))),
        Err(message) => Err(AppError::BadGateway(message)),
    }
}

/// `POST /api/v1/simkl/poll` — check whether the user has authorized yet.
pub async fn poll(State(state): State<AppState>) -> AppResult<Json<Value>> {
    let simkl = client(&state);
    match simkl.poll(&state.db).await {
        Ok(Some(_)) => Ok(Json(json!({ "connected": true }))),
        Ok(None) => Ok(Json(json!({ "connected": false, "pending": true }))),
        Err(message) => Err(AppError::BadGateway(message)),
    }
}

/// `POST /api/v1/simkl/disconnect` — drop stored tokens.
pub async fn disconnect(State(state): State<AppState>) -> Json<Value> {
    simkl::disconnect(&state.db).await;
    Json(json!({ "connected": false }))
}

/// `POST /api/v1/simkl/scrobble` — fire-and-forget start/pause/stop scrobble.
#[derive(Deserialize)]
pub struct ScrobbleRequest {
    pub action: String,
    pub imdb_id: String,
    pub media_type: String,
    #[serde(default)]
    pub season: Option<i64>,
    #[serde(default)]
    pub episode: Option<i64>,
    #[serde(default)]
    pub position_ms: i64,
    #[serde(default)]
    pub duration_ms: Option<i64>,
    #[serde(default)]
    pub completed: Option<bool>,
}

pub async fn scrobble(
    State(state): State<AppState>,
    Json(request): Json<ScrobbleRequest>,
) -> Json<Value> {
    let simkl = client(&state);
    if !simkl.configured() {
        return Json(json!({ "skipped": true }));
    }
    let Some(token) = simkl::access_token(&state.db).await else {
        return Json(json!({ "skipped": true }));
    };

    let progress = progress_pct(request.position_ms, request.duration_ms, request.completed.unwrap_or(false));
    match simkl
        .scrobble(
            &token,
            &request.action,
            &request.imdb_id,
            &request.media_type,
            request.season,
            request.episode,
            progress,
        )
        .await
    {
        Ok(()) => Json(json!({ "ok": true })),
        Err(message) => {
            tracing::warn!(target: "simkl", "{message}");
            Json(json!({ "ok": false }))
        }
    }
}

/// `GET /api/v1/simkl/watchlist?limit=` — the user's watchlist, for a shelf.
#[derive(Deserialize)]
pub struct WatchlistQuery {
    limit: Option<u32>,
}

pub async fn watchlist(
    State(state): State<AppState>,
    Query(query): Query<WatchlistQuery>,
) -> AppResult<Json<Value>> {
    let simkl = client(&state);
    if !simkl.configured() {
        return Ok(Json(json!({ "items": [] })));
    }
    let Some(token) = simkl::access_token(&state.db).await else {
        return Ok(Json(json!({ "items": [] })));
    };

    let limit = query.limit.unwrap_or(50).clamp(1, 100) as usize;
    let mut items = simkl.watchlist(&token).await.map_err(AppError::BadGateway)?;
    items.truncate(limit);
    Ok(Json(json!({ "items": items })))
}

/// 0–100 playback percentage for a scrobble.
fn progress_pct(position_ms: i64, duration_ms: Option<i64>, completed: bool) -> f64 {
    if completed {
        return 100.0;
    }
    match duration_ms {
        Some(duration) if duration > 0 => {
            ((position_ms as f64 / duration as f64) * 100.0).clamp(0.0, 100.0)
        }
        _ => 0.0,
    }
}
