use axum::extract::State;
use axum::Json;

use crate::error::AppResult;
use crate::scanner::{self, ScanSummary};
use crate::AppState;

pub async fn trigger(State(state): State<AppState>) -> AppResult<Json<ScanSummary>> {
    let summary = scanner::scan(&state.db, &state.config).await?;
    Ok(Json(summary))
}
