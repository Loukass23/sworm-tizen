mod anime;
mod favorites;
mod library;
mod media;
mod playback;
mod poster;
mod scan;
mod stream;
mod streams;
mod tizen;

use axum::routing::{get, post};
use axum::Router;

use crate::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/library", get(library::list))
        .route("/api/v1/media/{id}", get(media::detail))
        .route("/api/v1/media/{id}/poster", get(poster::poster))
        .route("/api/v1/media/{id}/backdrop", get(poster::backdrop))
        .route("/api/v1/series/{id}", get(media::series_detail))
        .route("/api/v1/series/{id}/poster", get(poster::series_poster))
        .route("/api/v1/series/{id}/backdrop", get(poster::series_backdrop))
        .route("/api/v1/media/{id}/favorite", post(favorites::set))
        .route("/api/v1/playback/progress", post(playback::upsert))
        .route("/api/v1/scan", post(scan::trigger))
        .route("/api/v1/streams/resolve", post(streams::resolve))
        .route("/api/v1/anime/search", get(anime::search))
        .route("/api/v1/anime/{id}", get(anime::details))
        .route("/api/v1/tizen/preview.json", get(tizen::preview))
        .route("/media/{*path}", get(stream::stream))
        .route("/health", get(health))
}

async fn health() -> &'static str {
    "ok"
}
