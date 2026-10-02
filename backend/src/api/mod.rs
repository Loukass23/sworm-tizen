mod anime;
mod catalog;
mod favorites;
mod harbor;
mod library;
mod media;
mod metadata;
mod playback;
mod poster;
mod remote;
mod scan;
mod settings;
mod stream;
mod streams;
mod tizen;
mod tracking;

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
        .route("/api/v1/catalog/watched", post(catalog::watched))
        .route("/api/v1/catalog/{media_type}/{id}", get(catalog::catalog))
        .route("/api/v1/catalog/{media_type}/{id}/meta", get(catalog::detail))
        .route("/api/v1/metadata/{media_type}/{imdb_id}", get(metadata::enriched_detail))
        .route("/api/v1/metadata/person/{id}", get(metadata::person_detail))
        .route("/api/v1/metadata/ratings/{imdb_id}", get(metadata::ratings))
        .route("/api/v1/library", get(library::list))
        .route("/api/v1/media/{id}", get(media::detail))
        .route("/api/v1/media/{id}/poster", get(poster::poster))
        .route("/api/v1/media/{id}/backdrop", get(poster::backdrop))
        .route("/api/v1/series/{id}", get(media::series_detail))
        .route("/api/v1/series/{id}/poster", get(poster::series_poster))
        .route("/api/v1/series/{id}/backdrop", get(poster::series_backdrop))
        .route("/api/v1/media/{id}/favorite", post(favorites::set))
        .route("/api/v1/media/{id}/watched", post(favorites::set_watched))
        .route("/api/v1/playback/progress", post(playback::upsert))
        .route("/api/v1/scan", post(scan::trigger))
        .route("/api/v1/streams/resolve", post(streams::resolve))
        .route("/api/v1/streams/candidates", post(streams::candidates))
        .route("/api/v1/anime/browse", get(anime::browse))
        .route("/api/v1/anime/search", get(anime::search))
        .route("/api/v1/anime/{id}", get(anime::details))
        .route("/api/v1/tracking/status", get(tracking::status))
        .route("/api/v1/tracking/connect", post(tracking::connect))
        .route("/api/v1/tracking/poll", post(tracking::poll))
        .route("/api/v1/tracking/disconnect", post(tracking::disconnect))
        .route("/api/v1/tracking/scrobble", post(tracking::scrobble))
        .route("/api/v1/tracking/watchlist", get(tracking::watchlist))
        .route(
            "/api/v1/tracking/watchlist/add",
            post(tracking::watchlist_add),
        )
        .route(
            "/api/v1/tracking/watchlist/remove",
            post(tracking::watchlist_remove),
        )
        .route("/api/v1/tracking/watched", post(tracking::watched))
        .route("/api/v1/providers", get(settings::sources))
        .route(
            "/api/v1/settings",
            get(settings::get_app_settings).put(settings::put_app_settings),
        )
        .route("/api/v1/harbor/detect", get(harbor::detect_backups))
        .route(
            "/api/v1/harbor/import",
            post(harbor::import_backup).layer(axum::extract::DefaultBodyLimit::max(50 * 1024 * 1024)),
        )
        .route("/api/v1/harbor/export", get(harbor::export_backup))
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
