use axum::extract::{Path, State};
use axum::Json;
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::models::FavoriteInput;
use crate::AppState;

pub async fn set(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<FavoriteInput>,
) -> AppResult<Json<Value>> {
    let conn = state.db.lock().await;

    let exists: bool = conn
        .query_row("SELECT 1 FROM media_items WHERE id = ?1", [id], |_| Ok(()))
        .optional()?
        .is_some();
    if !exists {
        return Err(AppError::NotFound);
    }

    if input.favorite {
        conn.execute(
            "INSERT INTO favorites (media_id, created_at) VALUES (?1, ?2) ON CONFLICT(media_id) DO NOTHING",
            rusqlite::params![id, crate::db::now_ms()],
        )?;
    } else {
        conn.execute("DELETE FROM favorites WHERE media_id = ?1", [id])?;
    }

    Ok(Json(json!({ "media_id": id, "favorite": input.favorite })))
}

#[derive(Deserialize)]
pub struct WatchedInput {
    pub watched: bool,
}

/// `POST /api/v1/media/{id}/watched` — set a local item's watched flag.
///
/// Reuses `playback_state.completed` (the same flag playback writes on
/// completion), so a manually-marked item behaves identically to a finished one.
pub async fn set_watched(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<WatchedInput>,
) -> AppResult<Json<Value>> {
    let conn = state.db.lock().await;

    let exists: bool = conn
        .query_row("SELECT 1 FROM media_items WHERE id = ?1", [id], |_| Ok(()))
        .optional()?
        .is_some();
    if !exists {
        return Err(AppError::NotFound);
    }

    conn.execute(
        "INSERT INTO playback_state (media_id, position_ms, duration_ms, completed, updated_at) \
         VALUES (?1, 0, NULL, ?2, ?3) \
         ON CONFLICT(media_id) DO UPDATE SET \
            completed = excluded.completed, \
            updated_at = excluded.updated_at",
        rusqlite::params![id, input.watched as i64, crate::db::now_ms()],
    )?;

    Ok(Json(json!({ "media_id": id, "watched": input.watched })))
}
