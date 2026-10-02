#![allow(dead_code)]

use std::sync::Arc;
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::http::{HeaderMap, Request, StatusCode};
use swormharbor_backend::{app, config::Config, db::Database, AppState};
use tower::ServiceExt;

pub struct TestHarness {
    pub router: axum::Router,
    pub db: Database,
    pub media: tempfile::TempDir,
    pub config: Arc<Config>,
    _client: tempfile::TempDir,
}

pub async fn harness() -> TestHarness {
    let db = Database::in_memory().await.expect("in-memory db");
    let media = tempfile::tempdir().expect("media tmp");
    let client = tempfile::tempdir().expect("client tmp");

    let config = Arc::new(Config {
        bind: "0.0.0.0:0".to_owned(),
        media_root: media.path().to_path_buf(),
        db_path: Default::default(),
        client_dist: client.path().to_path_buf(),
        rescan_interval: Duration::from_secs(60),
        ffprobe: None,
        public_url: None,
        simkl_client_id: None,
        tmdb_api_key: None,
        tvdb_api_key: None,
        fanart_api_key: None,
        omdb_api_key: None,
        anilist_client_id: None,
    });

    let state = AppState {
        db: db.clone(),
        config: config.clone(),
        http: reqwest::Client::new(),
        remote: swormharbor_backend::RemoteHub::new(),
    };

    TestHarness {
        router: app(state),
        db,
        media,
        config,
        _client: client,
    }
}

pub async fn get(router: &axum::Router, uri: &str) -> (StatusCode, Bytes) {
    let req = Request::builder().uri(uri).body(Body::empty()).unwrap();
    send(router, req).await
}

pub async fn get_with_range(
    router: &axum::Router,
    uri: &str,
    range: &str,
) -> (StatusCode, Bytes, HeaderMap) {
    let req = Request::builder()
        .uri(uri)
        .header("range", range)
        .body(Body::empty())
        .unwrap();
    let resp = router.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let headers = resp.headers().clone();
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
    (status, bytes, headers)
}

pub async fn post_json(router: &axum::Router, uri: &str, body: &str) -> (StatusCode, Bytes) {
    let req = Request::builder()
        .method("POST")
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.to_owned()))
        .unwrap();
    send(router, req).await
}

pub async fn put_json(router: &axum::Router, uri: &str, body: &str) -> (StatusCode, Bytes) {
    let req = Request::builder()
        .method("PUT")
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.to_owned()))
        .unwrap();
    send(router, req).await
}

async fn send(router: &axum::Router, req: Request<Body>) -> (StatusCode, Bytes) {
    let resp = router.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
    (status, bytes)
}
