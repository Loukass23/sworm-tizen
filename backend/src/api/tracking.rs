use axum::extract::{Query, State};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::tracking::{self, Scrobble, TrackingProvider, WatchItem};
use crate::AppState;

fn tracker(state: &AppState) -> std::sync::Arc<dyn tracking::TrackingProvider> {
    tracking::active(state)
}

/// `GET /api/v1/tracking/status` — configured/connected/user, without the token.
pub async fn status(State(state): State<AppState>) -> Json<Value> {
    let mut primary = tracker(&state).status(&state.db).await;
    let anilist = tracking::AnilistTracker::new(
        state.http.clone(),
        state.config.anilist_client_id.clone(),
    )
    .status(&state.db)
    .await;
    if let Some(obj) = primary.as_object_mut() {
        obj.insert("anilist".to_owned(), anilist);
    }
    Json(primary)
}

/// `POST /api/v1/tracking/connect` — start the OAuth device-code flow.
pub async fn connect(State(state): State<AppState>) -> AppResult<Json<Value>> {
    let tracker = tracker(&state);
    if !tracker.configured() {
        return Err(AppError::BadRequest(
            "tracking is not configured (set SIMKL_CLIENT_ID)".to_owned(),
        ));
    }
    tracker
        .connect(&state.db)
        .await
        .map(Json)
        .map_err(AppError::BadGateway)
}

/// `POST /api/v1/tracking/poll` — check whether the user has authorized yet.
pub async fn poll(State(state): State<AppState>) -> AppResult<Json<Value>> {
    let tracker = tracker(&state);
    match tracker.poll(&state.db).await {
        Ok(true) => Ok(Json(json!({ "connected": true }))),
        Ok(false) => Ok(Json(json!({ "connected": false, "pending": true }))),
        Err(message) => Err(AppError::BadGateway(message)),
    }
}

/// `POST /api/v1/tracking/disconnect` — drop stored credentials.
pub async fn disconnect(State(state): State<AppState>) -> Json<Value> {
    tracker(&state).disconnect(&state.db).await;
    Json(json!({ "connected": false }))
}

/// `POST /api/v1/tracking/scrobble` — fire-and-forget start/pause/stop scrobble.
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
    let tracker = tracking::provider_for(&state, &request.media_type, &request.imdb_id);
    if !tracker.configured() || tracking::access_token(&state.db, tracker.id()).await.is_none() {
        return Json(json!({ "skipped": true }));
    }

    let scrobble = Scrobble {
        action: request.action,
        imdb_id: request.imdb_id,
        media_type: request.media_type,
        season: request.season,
        episode: request.episode,
        progress: progress_pct(
            request.position_ms,
            request.duration_ms,
            request.completed.unwrap_or(false),
        ),
    };

    match tracker.scrobble(&state.db, &scrobble).await {
        Ok(()) => Json(json!({ "ok": true })),
        Err(message) => {
            tracing::warn!(target: "tracking", "{message}");
            Json(json!({ "ok": false }))
        }
    }
}

/// `GET /api/v1/tracking/watchlist?limit=` — the user's watchlist, for a shelf.
#[derive(Deserialize)]
pub struct WatchlistQuery {
    limit: Option<u32>,
}

pub async fn watchlist(
    State(state): State<AppState>,
    Query(query): Query<WatchlistQuery>,
) -> AppResult<Json<Value>> {
    let tracker = tracker(&state);
    if !tracker.configured() || tracking::access_token(&state.db, tracker.id()).await.is_none() {
        return Ok(Json(json!({ "items": [] })));
    }

    let limit = query.limit.unwrap_or(50).clamp(1, 100) as usize;
    let mut items = tracker
        .watchlist(&state.db, limit)
        .await
        .map_err(AppError::BadGateway)?;
    items.truncate(limit);
    Ok(Json(json!({ "items": items })))
}

/// `POST /api/v1/tracking/watchlist/add` — add an item to the watchlist.
pub async fn watchlist_add(
    State(state): State<AppState>,
    Json(item): Json<WatchItem>,
) -> Json<Value> {
    let tracker = tracking::provider_for(&state, &item.media_type, &item.imdb_id);
    log_result("add_to_watchlist", tracker.add_to_watchlist(&state.db, &item).await);
    Json(json!({ "ok": true }))
}

/// `POST /api/v1/tracking/watchlist/remove` — remove an item from the watchlist.
pub async fn watchlist_remove(
    State(state): State<AppState>,
    Json(item): Json<WatchItem>,
) -> Json<Value> {
    let tracker = tracking::provider_for(&state, &item.media_type, &item.imdb_id);
    log_result(
        "remove_from_watchlist",
        tracker.remove_from_watchlist(&state.db, &item).await,
    );
    Json(json!({ "ok": true }))
}

/// `POST /api/v1/tracking/watched` — push a watched / unwatched transition.
#[derive(Deserialize)]
pub struct WatchedRequest {
    #[serde(flatten)]
    pub item: WatchItem,
    pub watched: bool,
}

pub async fn watched(
    State(state): State<AppState>,
    Json(request): Json<WatchedRequest>,
) -> Json<Value> {
    let tracker = tracking::provider_for(&state, &request.item.media_type, &request.item.imdb_id);
    log_result(
        "mark_watched",
        tracker
            .mark_watched(&state.db, &request.item, request.watched)
            .await,
    );
    Json(json!({ "ok": true, "watched": request.watched }))
}

/// A best-effort tracking write: log a failure, never surface it.
fn log_result(operation: &str, result: Result<(), String>) {
    if let Err(message) = result {
        tracing::warn!(target: "tracking", "{operation}: {message}");
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_percentage_clamps_and_completes() {
        assert_eq!(progress_pct(0, Some(1000), false), 0.0);
        assert_eq!(progress_pct(250, Some(1000), false), 25.0);
        assert_eq!(progress_pct(2500, Some(1000), false), 100.0);
        // No/zero duration cannot yield a percentage.
        assert_eq!(progress_pct(250, None, false), 0.0);
        assert_eq!(progress_pct(250, Some(0), false), 0.0);
        // Completed short-circuits to 100 regardless of position.
        assert_eq!(progress_pct(0, None, true), 100.0);
    }
}
