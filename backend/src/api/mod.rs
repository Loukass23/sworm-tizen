mod favorites;
mod library;
mod media;
mod playback;
mod scan;
mod stream;

use axum::routing::{get, post};
use axum::Router;

use crate::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/library", get(library::list))
        .route("/api/v1/media/{id}", get(media::detail))
        .route("/api/v1/series/{id}", get(media::series_detail))
        .route("/api/v1/media/{id}/favorite", post(favorites::set))
        .route("/api/v1/playback/progress", post(playback::upsert))
        .route("/api/v1/scan", post(scan::trigger))
        .route("/media/{*path}", get(stream::stream))
        .route("/health", get(health))
}

async fn health() -> &'static str {
    "ok"
}
