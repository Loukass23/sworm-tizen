mod anime;
mod catalog;
mod favorites;
mod library;
mod media;
mod playback;
mod poster;
mod remote;
mod scan;
mod settings;
mod simkl;
mod stream;
mod streams;
mod tizen;

use axum::extract::Query;
use axum::routing::{get, post};
use axum::Router;
use serde::Deserialize;

use crate::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/catalogs", get(catalog::list))
        .route("/api/v1/catalog/search", get(catalog::search))
        .route("/api/v1/catalog/stream", post(catalog::stream))
        .route("/api/v1/catalog/continue", get(catalog::continue_watching))
        .route("/api/v1/catalog/progress", post(catalog::progress))
        .route("/api/v1/catalog/favorite", post(catalog::favorite))
        .route("/api/v1/catalog/{media_type}/{id}", get(catalog::catalog))
        .route("/api/v1/catalog/{media_type}/{id}/meta", get(catalog::detail))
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
        .route("/api/v1/streams/candidates", post(streams::candidates))
        .route("/api/v1/anime/browse", get(anime::browse))
        .route("/api/v1/anime/search", get(anime::search))
        .route("/api/v1/anime/{id}", get(anime::details))
        .route("/api/v1/simkl/status", get(simkl::status))
        .route("/api/v1/simkl/connect", post(simkl::connect))
        .route("/api/v1/simkl/poll", post(simkl::poll))
        .route("/api/v1/simkl/disconnect", post(simkl::disconnect))
        .route("/api/v1/simkl/scrobble", post(simkl::scrobble))
        .route("/api/v1/simkl/watchlist", get(simkl::watchlist))
        .route("/api/v1/providers", get(settings::sources))
        .route(
            "/api/v1/settings",
            get(settings::get_app_settings).put(settings::put_app_settings),
        )
        .route("/api/v1/remote/room", post(remote::create_room))
        .route("/api/remote", get(remote::ws))
        .route("/remote", get(remote::page))
        .route("/api/v1/tizen/preview.json", get(tizen::preview))
        .route("/api/v1/clientlog", get(clientlog))
        .route("/media/{*path}", get(stream::stream))
        .route("/health", get(health))
}

async fn health() -> &'static str {
    "ok"
}

#[derive(Deserialize)]
struct ClientLogQuery {
    msg: Option<String>,
}

/// Receives a client-side error beacon (the TV has no readable console here) and
/// logs it at ERROR so it surfaces in the backend log.
async fn clientlog(Query(query): Query<ClientLogQuery>) -> &'static str {
    tracing::error!(target: "client", "{}", query.msg.unwrap_or_default());
    "ok"
}
