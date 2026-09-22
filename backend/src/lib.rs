pub mod api;
pub mod config;
pub mod db;
pub mod error;
pub mod guess;
pub mod models;
pub mod providers;
pub mod scanner;

use std::sync::Arc;

use axum::Router;
use tower_http::services::{ServeDir, ServeFile};

pub use config::Config;
pub use db::Database;
pub use error::{AppError, AppResult};

/// Shared application state, cheap to clone.
#[derive(Clone)]
pub struct AppState {
    pub db: Database,
    pub config: Arc<Config>,
    pub http: reqwest::Client,
}

/// Build the full router: API routes + SPA static fallback.
pub fn app(state: AppState) -> Router {
    let index_html = state.config.client_dist.join("index.html");
    let serve_client = ServeDir::new(&state.config.client_dist).not_found_service(ServeFile::new(index_html));

    api::router().fallback_service(serve_client).with_state(state)
}
