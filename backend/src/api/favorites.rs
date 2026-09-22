use axum::extract::{Path, State};
use axum::Json;
use rusqlite::OptionalExtension;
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
