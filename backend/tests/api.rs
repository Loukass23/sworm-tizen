mod common;

use axum::http::StatusCode;
use common::{get, harness, post_json};
use serde_json::Value;
use sworm_backend::{providers, scanner};

#[tokio::test]
async fn scan_indexes_movies_and_series() {
    let h = harness().await;

    let movies = h.media.path().join("Movies");
    std::fs::create_dir_all(&movies).unwrap();
    std::fs::write(movies.join("Inception (2010) 1080p.mp4"), b"fake").unwrap();

    let series = h.media.path().join("Series").join("Test Show").join("S01");
    std::fs::create_dir_all(&series).unwrap();
    std::fs::write(series.join("Test.Show.S01E01.720p.mkv"), b"fake").unwrap();
    std::fs::write(series.join("Test.Show.S01E02.720p.mkv"), b"fake").unwrap();

    let summary = scanner::scan(&h.db, &h.config).await.unwrap();
    assert_eq!(summary.added, 3);
    assert_eq!(summary.libraries.len(), 2);

    let (status, body) = get(&h.router, "/api/v1/library?kind=movie").await;
    assert_eq!(status, StatusCode::OK);
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["total"], 1);
    assert_eq!(v["items"][0]["title"], "Inception");
    assert_eq!(v["items"][0]["year"], 2010);
    assert_eq!(v["items"][0]["resolution"], "1080p");

    let (status, body) = get(&h.router, "/api/v1/library?kind=series").await;
    assert_eq!(status, StatusCode::OK);
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["total"], 2);
    assert_eq!(v["items"][0]["kind"], "episode");
    assert_eq!(v["items"][0]["series_title"], "Test Show");
}

#[tokio::test]
async fn media_detail_includes_stream_url_and_resume() {
    let h = harness().await;
    let movies = h.media.path().join("Movies");
    std::fs::create_dir_all(&movies).unwrap();
    std::fs::write(movies.join("The Matrix (1999) 1080p.mp4"), b"matrix-data").unwrap();
    scanner::scan(&h.db, &h.config).await.unwrap();

    let (status, _) = post_json(
        &h.router,
        "/api/v1/playback/progress",
        r#"{"media_id":1,"position_ms":1500,"duration_ms":5400000,"completed":false}"#,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = get(&h.router, "/api/v1/media/1").await;
    assert_eq!(status, StatusCode::OK);
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["title"], "The Matrix");
    assert_eq!(v["stream_url"], "/media/Movies/The%20Matrix%20%281999%29%201080p.mp4");
    assert_eq!(v["resume"]["position_ms"], 1500);
    assert_eq!(v["resume"]["completed"], false);
}

#[tokio::test]
async fn media_detail_unknown_id_returns_404() {
    let h = harness().await;
    let (status, _) = get(&h.router, "/api/v1/media/999").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn series_detail_groups_episodes_by_season() {
    let h = harness().await;
    let s01 = h.media.path().join("Series").join("Test Show").join("Season 1");
    std::fs::create_dir_all(&s01).unwrap();
    std::fs::write(s01.join("Test.Show.S01E01.1080p.mkv"), b"x").unwrap();
    std::fs::write(s01.join("Test.Show.S01E02.1080p.mkv"), b"x").unwrap();

    let s02 = h.media.path().join("Series").join("Test Show").join("Season 2");
    std::fs::create_dir_all(&s02).unwrap();
    std::fs::write(s02.join("Test.Show.S02E01.720p.mkv"), b"x").unwrap();

    scanner::scan(&h.db, &h.config).await.unwrap();

    let (_, body) = get(&h.router, "/api/v1/library?kind=series").await;
    let list: Value = serde_json::from_slice(&body).unwrap();
    let first_id = list["items"][0]["id"].as_i64().unwrap();

    let (_, body) = get(&h.router, &format!("/api/v1/media/{first_id}")).await;
    let detail: Value = serde_json::from_slice(&body).unwrap();
    let series_id = detail["series_id"].as_i64().unwrap();

    let (status, body) = get(&h.router, &format!("/api/v1/series/{series_id}")).await;
    assert_eq!(status, StatusCode::OK);
    let sd: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(sd["title"], "Test Show");
    assert_eq!(sd["seasons"].as_array().unwrap().len(), 2);
    assert_eq!(sd["seasons"][0]["number"], 1);
    assert_eq!(sd["seasons"][0]["episodes"].as_array().unwrap().len(), 2);
    assert_eq!(sd["seasons"][1]["number"], 2);
    assert_eq!(sd["seasons"][1]["episodes"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn favorite_toggle_reflects_in_library() {
    let h = harness().await;
    let movies = h.media.path().join("Movies");
    std::fs::create_dir_all(&movies).unwrap();
    std::fs::write(movies.join("Foo (2020).mp4"), b"x").unwrap();
    scanner::scan(&h.db, &h.config).await.unwrap();

    let (status, _) = post_json(&h.router, "/api/v1/media/1/favorite", r#"{"favorite":true}"#).await;
    assert_eq!(status, StatusCode::OK);

    let (_, body) = get(&h.router, "/api/v1/library?favorite=true").await;
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["total"], 1);

    let (_, body) = get(&h.router, "/api/v1/media/1").await;
    let d: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(d["favorite"], true);

    let (status, _) = post_json(&h.router, "/api/v1/media/1/favorite", r#"{"favorite":false}"#).await;
    assert_eq!(status, StatusCode::OK);

    let (_, body) = get(&h.router, "/api/v1/library?favorite=true").await;
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["total"], 0);
}

#[tokio::test]
async fn resume_progress_enables_continue_watching() {
    let h = harness().await;
    let movies = h.media.path().join("Movies");
    std::fs::create_dir_all(&movies).unwrap();
    std::fs::write(movies.join("Bar (2021).mp4"), b"x").unwrap();
    scanner::scan(&h.db, &h.config).await.unwrap();

    let (status, _) = post_json(
        &h.router,
        "/api/v1/playback/progress",
        r#"{"media_id":1,"position_ms":5000,"completed":false}"#,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (_, body) = get(&h.router, "/api/v1/library?progress=resume").await;
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["total"], 1);
    assert_eq!(v["items"][0]["progress"]["position_ms"], 5000);
}

#[tokio::test]
async fn progress_for_missing_media_returns_404() {
    let h = harness().await;
    let (status, _) = post_json(
        &h.router,
        "/api/v1/playback/progress",
        r#"{"media_id":42,"position_ms":1}"#,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn rescan_removes_deleted_files() {
    let h = harness().await;
    let movies = h.media.path().join("Movies");
    std::fs::create_dir_all(&movies).unwrap();
    let file = movies.join("Gone (2018).mp4");
    std::fs::write(&file, b"x").unwrap();

    scanner::scan(&h.db, &h.config).await.unwrap();
    let (_, body) = get(&h.router, "/api/v1/library?kind=movie").await;
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["total"], 1);

    std::fs::remove_file(&file).unwrap();
    let summary = scanner::scan(&h.db, &h.config).await.unwrap();
    assert_eq!(summary.removed, 1);

    let (_, body) = get(&h.router, "/api/v1/library?kind=movie").await;
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["total"], 0);
}

#[tokio::test]
async fn library_items_always_expose_artwork_urls() {
    let h = harness().await;
    let movies = h.media.path().join("Movies");
    std::fs::create_dir_all(&movies).unwrap();
    std::fs::write(movies.join("Inception (2010) 1080p.mp4"), b"x").unwrap();
    scanner::scan(&h.db, &h.config).await.unwrap();

    let (status, body) = get(&h.router, "/api/v1/library?kind=movie").await;
    assert_eq!(status, StatusCode::OK);
    let v: Value = serde_json::from_slice(&body).unwrap();
    let poster = v["items"][0]["poster_url"].as_str().unwrap();
    let backdrop = v["items"][0]["backdrop_url"].as_str().unwrap();
    assert!(poster.ends_with("/poster"), "unexpected poster: {poster}");
    assert!(backdrop.ends_with("/backdrop"), "unexpected backdrop: {backdrop}");
}

#[tokio::test]
async fn backdrop_placeholder_endpoint_returns_svg() {
    let h = harness().await;
    let movies = h.media.path().join("Movies");
    std::fs::create_dir_all(&movies).unwrap();
    std::fs::write(movies.join("Inception (2010) 1080p.mp4"), b"x").unwrap();
    scanner::scan(&h.db, &h.config).await.unwrap();

    let (status, body) = get(&h.router, "/api/v1/media/1/backdrop").await;
    assert_eq!(status, StatusCode::OK);
    assert!(String::from_utf8_lossy(&body).contains("<svg"));
    assert!(String::from_utf8_lossy(&body).contains("1920"));
}

#[tokio::test]
async fn stream_resolve_requires_configured_addons() {
    let h = harness().await;

    // Explicitly store an empty addon list so the DB value (empty) wins over
    // any `STREMIO_ADDONS` environment variable and the test stays deterministic.
    providers::set_setting(&h.db, "stremio_addons", "")
        .await
        .unwrap();

    let (status, body) = post_json(
        &h.router,
        "/api/v1/streams/resolve",
        r#"{"target_id":"tt1234567","media_type":"movie"}"#,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let v: Value = serde_json::from_slice(&body).unwrap();
    assert!(v["error"].as_str().unwrap().contains("no stream addons"));
}
