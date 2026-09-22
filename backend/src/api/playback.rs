use axum::extract::State;
use axum::Json;
use rusqlite::OptionalExtension;

use crate::error::{AppError, AppResult};
use crate::models::{Progress, ProgressInput};
use crate::AppState;

pub async fn upsert(
    State(state): State<AppState>,
    Json(input): Json<ProgressInput>,
) -> AppResult<Json<Progress>> {
    let completed = input.completed.unwrap_or(false);
    let conn = state.db.lock().await;

    let exists: bool = conn
        .query_row(
            "SELECT 1 FROM media_items WHERE id = ?1",
            [input.media_id],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    if !exists {
        return Err(AppError::NotFound);
    }

    conn.execute(
        "INSERT INTO playback_state (media_id, position_ms, duration_ms, completed, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5) \
         ON CONFLICT(media_id) DO UPDATE SET \
            position_ms = excluded.position_ms, \
            duration_ms = excluded.duration_ms, \
            completed = excluded.completed, \
            updated_at = excluded.updated_at",
        rusqlite::params![
            input.media_id,
            input.position_ms,
            input.duration_ms,
            completed as i64,
            crate::db::now_ms()
        ],
    )?;

    Ok(Json(Progress {
        position_ms: input.position_ms,
        duration_ms: input.duration_ms,
        completed,
    }))
}
