mod common;

use axum::http::StatusCode;
use common::{get, harness, post_json};
use serde_json::Value;
use swormharbor_backend::scanner;

#[tokio::test]
async fn preview_outputs_samsung_schema() {
    let h = harness().await;

    let movies = h.media.path().join("Movies");
    std::fs::create_dir_all(&movies).unwrap();
    std::fs::write(movies.join("Inception (2010) 1080p.mp4"), b"x").unwrap();
    scanner::scan(&h.db, &h.config).await.unwrap();

    // Mark playback progress so the item also appears in "Continue Watching".
    let (status, _) = post_json(
        &h.router,
        "/api/v1/playback/progress",
        r#"{"media_id":1,"position_ms":1000,"completed":false}"#,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = get(&h.router, "/api/v1/tizen/preview.json").await;
    assert_eq!(status, StatusCode::OK);

    let v: Value = serde_json::from_slice(&body).unwrap();

    let sections = v["sections"].as_array().expect("root has `sections` array");
    assert_eq!(sections.len(), 2); // Continue Watching + Recently Added

    let mut seen_stream_ids = 0usize;
    for section in sections {
        let tiles = section["tiles"].as_array().expect("section has `tiles` array");
        assert!(!tiles.is_empty());
        for tile in tiles {
            assert!(
                tile["image_url"]
                    .as_str()
                    .unwrap()
                    .ends_with("/api/v1/media/1/poster"),
                "image_url points to the server"
            );
            assert!(tile["title"].is_string());
            assert!(tile["subtitle"].is_string());

            // `action_data` is a JSON string of {"action_data":{"streamId":"1"}}.
            let action = tile["action_data"].as_str().expect("action_data is a string");
            let parsed: Value = serde_json::from_str(action).expect("action_data is valid JSON");
            assert_eq!(parsed["action_data"]["streamId"], "1");
            seen_stream_ids += 1;
        }
    }

    assert_eq!(seen_stream_ids, 2);
}

#[tokio::test]
async fn poster_endpoint_returns_svg() {
    let h = harness().await;

    let movies = h.media.path().join("Movies");
    std::fs::create_dir_all(&movies).unwrap();
    std::fs::write(movies.join("Inception (2010).mp4"), b"x").unwrap();
    scanner::scan(&h.db, &h.config).await.unwrap();

    let (status, body) = get(&h.router, "/api/v1/media/1/poster").await;
    assert_eq!(status, StatusCode::OK);
    let text = String::from_utf8(body.to_vec()).unwrap();
    assert!(text.contains("<svg"));
    assert!(text.contains("Inception"));
}

#[tokio::test]
async fn poster_unknown_media_returns_404() {
    let h = harness().await;
    let (status, _) = get(&h.router, "/api/v1/media/999/poster").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}
