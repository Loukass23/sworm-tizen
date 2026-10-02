pub mod api;
pub mod artwork;
pub mod config;
pub mod db;
pub mod error;
pub mod guess;
pub mod models;
pub mod providers;
pub mod remote;
pub mod scanner;
pub mod tracking;

use std::sync::Arc;

use axum::Router;

use tower_http::cors::{Any, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;

pub use config::Config;
pub use db::Database;
pub use error::{AppError, AppResult};
pub use remote::RemoteHub;

/// Shared application state, cheap to clone.
#[derive(Clone)]
pub struct AppState {
    pub db: Database,
    pub config: Arc<Config>,
    pub http: reqwest::Client,
    pub remote: RemoteHub,
}

/// Build the full router: API routes + SPA static fallback.
pub fn app(state: AppState) -> Router {
    // 1. Define a permissive CORS layer for development
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    let index_html = state.config.client_dist.join("index.html");

    // 2. Use .fallback() instead of .not_found_service()
    let serve_client =
        ServeDir::new(&state.config.client_dist).fallback(ServeFile::new(index_html));

    // 3. Remove the dangling Router::new() and chain directly
    api::router()
        .fallback_service(serve_client)
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .layer(axum::extract::DefaultBodyLimit::max(50 * 1024 * 1024))
        .with_state(state)
}
