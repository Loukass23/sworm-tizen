mod common;

use axum::http::StatusCode;
use common::{get, harness, post_json, put_json};
use serde_json::Value;
use swormharbor_backend::{providers, scanner};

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
async fn flat_series_filenames_parse_to_series_titles() {
    let h = harness().await;

    // Files placed directly in the `Series` library folder (no per-show folder).
    let series = h.media.path().join("Series");
    std::fs::create_dir_all(&series).unwrap();
    std::fs::write(series.join("Stranger Things S01E01.mp4"), b"x").unwrap();
    std::fs::write(series.join("Stranger Things S01E02.mp4"), b"x").unwrap();
    std::fs::write(series.join("Breaking.Bad.S02E05.1080p.mkv"), b"x").unwrap();

    scanner::scan(&h.db, &h.config).await.unwrap();

    let (status, body) = get(&h.router, "/api/v1/library?kind=series").await;
    assert_eq!(status, StatusCode::OK);
    let v: Value = serde_json::from_slice(&body).unwrap();

    let titles: Vec<&str> = v["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["series_title"].as_str().unwrap())
        .collect();

    assert!(titles.contains(&"Stranger Things"), "titles: {titles:?}");
    assert!(titles.contains(&"Breaking Bad"), "titles: {titles:?}");
    assert!(!titles.contains(&"Unknown Series"), "titles: {titles:?}");

    let breaking = v["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["series_title"] == "Breaking Bad")
        .unwrap();
    assert_eq!(breaking["season_number"], 2);
    assert_eq!(breaking["episode_number"], 5);
}

/// Minimal Stremio addon mock: manifest + one searchable series catalog + a
/// direct-URL stream for `Stranger Things` S01E01.
async fn mock_addon_server() -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            tokio::spawn(async move {
                let mut buf = vec![0u8; 8192];
                let Ok(n) = socket.read(&mut buf).await else {
                    return;
                };
                if n == 0 {
                    return;
                }
                let request = String::from_utf8_lossy(&buf[..n]);
                let path = request
                    .lines()
                    .next()
                    .and_then(|line| line.split_whitespace().nth(1))
                    .unwrap_or("")
                    .to_owned();

                let body = if path.contains("/manifest.json") {
                    r#"{"catalogs":[{"type":"series","id":"top","extra":[{"name":"search"}]},{"type":"movie","id":"top","extra":[{"name":"search"}]}]}"#.to_owned()
                } else if path.contains("/catalog/series/") {
                    r#"{"metas":[{"id":"tt4574334","type":"series","name":"Stranger Things","releaseInfo":"2016"}]}"#.to_owned()
                } else if path.contains("/stream/series/tt4574334:1:1") {
                    format!(
                        r#"{{"streams":[{{"name":"Mock 1080p","url":"http://127.0.0.1:{}/stream.mp4"}}]}}"#,
                        addr.port()
                    )
                } else {
                    "{}".to_owned()
                };

                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = socket.write_all(response.as_bytes()).await;
                let _ = socket.flush().await;
            });
        }
    });

    format!("http://127.0.0.1:{}", addr.port())
}

#[tokio::test]
async fn media_detail_resolves_remote_stream_when_local_file_is_empty() {
    let h = harness().await;
    let addon_base = mock_addon_server().await;
    providers::set_setting(&h.db, "stremio_addons", &addon_base)
        .await
        .unwrap();

    let series = h.media.path().join("Series");
    std::fs::create_dir_all(&series).unwrap();
    // A zero-byte "release" placeholder: nothing playable on disk.
    std::fs::write(series.join("Stranger Things S01E01.mp4"), b"").unwrap();
    scanner::scan(&h.db, &h.config).await.unwrap();

    let (_, body) = get(&h.router, "/api/v1/library?kind=series").await;
    let list: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(list["items"][0]["series_title"], "Stranger Things");
    let id = list["items"][0]["id"].as_i64().unwrap();

    let (status, body) = get(&h.router, &format!("/api/v1/media/{id}")).await;
    assert_eq!(status, StatusCode::OK);
    let detail: Value = serde_json::from_slice(&body).unwrap();
    let stream = detail["stream_url"].as_str().unwrap();
    assert!(
        stream.starts_with("http://127.0.0.1:") && stream.ends_with("/stream.mp4"),
        "expected a resolved external stream, got {stream}"
    );
}

#[tokio::test]
async fn rescan_repairs_stale_metadata_without_file_changes() {
    let h = harness().await;
    let series = h.media.path().join("Series");
    std::fs::create_dir_all(&series).unwrap();
    std::fs::write(series.join("Stranger Things S01E01.mp4"), b"x").unwrap();
    scanner::scan(&h.db, &h.config).await.unwrap();

    // Simulate rows written by an older parser (before the title fix).
    {
        let conn = h.db.lock().await;
        conn.execute("UPDATE media_items SET title = 'Episode 1'", [])
            .unwrap();
        conn.execute("UPDATE series SET title = 'Unknown Series'", [])
            .unwrap();
    }

    let summary = scanner::scan(&h.db, &h.config).await.unwrap();
    assert_eq!(summary.updated, 1, "stale classification should be refreshed");

    let (_, body) = get(&h.router, "/api/v1/library?kind=series").await;
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["items"][0]["series_title"], "Stranger Things");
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

#[tokio::test]
async fn stream_candidates_returns_ranked_list_for_catalog_item() {
    let h = harness().await;
    let addon_base = mock_addon_server().await;
    providers::set_setting(&h.db, "stremio_addons", &addon_base)
        .await
        .unwrap();

    let (status, body) = post_json(
        &h.router,
        "/api/v1/streams/candidates",
        r#"{"title":"Stranger Things","media_type":"series","season":1,"episode":1}"#,
    )
    .await;

    assert_eq!(status, StatusCode::OK);
    let v: Value = serde_json::from_slice(&body).unwrap();
    let streams = v["streams"].as_array().unwrap();
    assert_eq!(streams.len(), 1, "expected one candidate, got {streams:?}");
    assert!(streams[0]["url"].as_str().unwrap().ends_with("/stream.mp4"));
}

#[tokio::test]
async fn catalog_progress_round_trips_and_surfaces_in_continue() {
    let h = harness().await;

    // A movie, then an episode (which must key as `tt…:S:E`).
    let (status, _) = post_json(
        &h.router,
        "/api/v1/catalog/progress",
        r#"{"imdb_id":"tt0133093","media_type":"movie","title":"The Matrix","position_ms":42000,"duration_ms":8100000,"completed":false}"#,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, _) = post_json(
        &h.router,
        "/api/v1/catalog/progress",
        r#"{"imdb_id":"tt0903747","media_type":"series","title":"Breaking Bad","season":1,"episode":1,"position_ms":90000,"completed":false}"#,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // A completed item must be excluded from the continue list.
    let (status, _) = post_json(
        &h.router,
        "/api/v1/catalog/progress",
        r#"{"imdb_id":"tt0111161","media_type":"movie","title":"The Shawshank Redemption","position_ms":5000,"completed":true}"#,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (_, body) = get(&h.router, "/api/v1/catalog/continue").await;
    let v: Value = serde_json::from_slice(&body).unwrap();
    let items = v["items"].as_array().unwrap();
    assert_eq!(items.len(), 2, "completed items must not appear: {items:?}");

    let movie = items.iter().find(|i| i["imdb_id"] == "tt0133093").unwrap();
    assert_eq!(movie["key"], "tt0133093");
    assert_eq!(movie["progress"]["position_ms"], 42000);

    let episode = items.iter().find(|i| i["imdb_id"] == "tt0903747").unwrap();
    assert_eq!(episode["key"], "tt0903747:1:1");
    assert_eq!(episode["season"], 1);
    assert_eq!(episode["episode"], 1);
    assert_eq!(episode["progress"]["position_ms"], 90000);
}

#[tokio::test]
async fn catalog_progress_updates_existing_key() {
    let h = harness().await;

    let (status, _) = post_json(
        &h.router,
        "/api/v1/catalog/progress",
        r#"{"imdb_id":"tt0133093","media_type":"movie","title":"The Matrix","position_ms":1000,"completed":false}"#,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, _) = post_json(
        &h.router,
        "/api/v1/catalog/progress",
        r#"{"imdb_id":"tt0133093","media_type":"movie","title":"The Matrix","position_ms":2000,"completed":false}"#,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (_, body) = get(&h.router, "/api/v1/catalog/continue").await;
    let v: Value = serde_json::from_slice(&body).unwrap();
    let items = v["items"].as_array().unwrap();
    assert_eq!(items.len(), 1, "same key must upsert, not duplicate");
    assert_eq!(items[0]["progress"]["position_ms"], 2000);
}

#[tokio::test]
async fn catalog_watched_round_trips_and_hides_from_continue() {
    let h = harness().await;

    // An in-progress movie appears in Continue Watching.
    let (status, _) = post_json(
        &h.router,
        "/api/v1/catalog/progress",
        r#"{"imdb_id":"tt0133093","media_type":"movie","title":"The Matrix","position_ms":42000,"duration_ms":8100000,"completed":false}"#,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (_, body) = get(&h.router, "/api/v1/catalog/continue").await;
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["items"].as_array().unwrap().len(), 1);

    // Marking it watched persists the title-level flag...
    let (status, body) = post_json(
        &h.router,
        "/api/v1/catalog/watched",
        r#"{"imdb_id":"tt0133093","media_type":"movie","title":"The Matrix","watched":true}"#,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["watched"], true);

    // ...and drops it from Continue Watching.
    let (_, body) = get(&h.router, "/api/v1/catalog/continue").await;
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["items"].as_array().unwrap().len(), 0);

    // Unwatching restores the in-progress entry.
    let (status, _) = post_json(
        &h.router,
        "/api/v1/catalog/watched",
        r#"{"imdb_id":"tt0133093","media_type":"movie","title":"The Matrix","watched":false}"#,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (_, body) = get(&h.router, "/api/v1/catalog/continue").await;
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["items"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn catalog_watched_marking_a_series_clears_its_episodes() {
    let h = harness().await;

    for (season, episode) in [(1, 1), (1, 2)] {
        let body = format!(
            r#"{{"imdb_id":"tt0903747","media_type":"series","title":"Breaking Bad","season":{season},"episode":{episode},"position_ms":90000,"completed":false}}"#
        );
        let (status, _) = post_json(&h.router, "/api/v1/catalog/progress", &body).await;
        assert_eq!(status, StatusCode::OK);
    }

    let (_, body) = get(&h.router, "/api/v1/catalog/continue").await;
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["items"].as_array().unwrap().len(), 2);

    let (status, _) = post_json(
        &h.router,
        "/api/v1/catalog/watched",
        r#"{"imdb_id":"tt0903747","media_type":"series","title":"Breaking Bad","watched":true}"#,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (_, body) = get(&h.router, "/api/v1/catalog/continue").await;
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["items"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn media_watched_toggles_completion() {
    let h = harness().await;
    let movies = h.media.path().join("Movies");
    std::fs::create_dir_all(&movies).unwrap();
    std::fs::write(movies.join("Foo (2020).mp4"), b"x").unwrap();
    scanner::scan(&h.db, &h.config).await.unwrap();

    let (status, body) = post_json(&h.router, "/api/v1/media/1/watched", r#"{"watched":true}"#).await;
    assert_eq!(status, StatusCode::OK);
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["watched"], true);

    let (_, body) = get(&h.router, "/api/v1/media/1").await;
    let d: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(d["watched"], true);
    assert_eq!(d["resume"]["completed"], true);

    // It now shows up under the completed filter.
    let (_, body) = get(&h.router, "/api/v1/library?progress=completed").await;
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["total"], 1);

    let (status, _) = post_json(&h.router, "/api/v1/media/1/watched", r#"{"watched":false}"#).await;
    assert_eq!(status, StatusCode::OK);
    let (_, body) = get(&h.router, "/api/v1/media/1").await;
    let d: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(d["watched"], false);
}

#[tokio::test]
async fn media_watched_unknown_id_returns_404() {
    let h = harness().await;
    let (status, _) = post_json(&h.router, "/api/v1/media/999/watched", r#"{"watched":true}"#).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn tracking_unconfigured_is_inert() {
    let h = harness().await;

    let (status, body) = get(&h.router, "/api/v1/tracking/status").await;
    assert_eq!(status, StatusCode::OK);
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["configured"], false);
    assert_eq!(v["connected"], false);
    assert_eq!(v["provider"], "simkl");

    // Scrobble is a silent no-op (no token, no client id).
    let (status, body) = post_json(
        &h.router,
        "/api/v1/tracking/scrobble",
        r#"{"action":"start","imdb_id":"tt0133093","media_type":"movie","position_ms":1000}"#,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["skipped"], true);

    // Connect requires a client id.
    let (status, _) = post_json(&h.router, "/api/v1/tracking/connect", "{}").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Watchlist returns empty when unconfigured.
    let (status, body) = get(&h.router, "/api/v1/tracking/watchlist").await;
    assert_eq!(status, StatusCode::OK);
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["items"].as_array().unwrap().len(), 0);

    // Watchlist/watched mutations are inert no-ops when unconfigured.
    for route in [
        "/api/v1/tracking/watchlist/add",
        "/api/v1/tracking/watchlist/remove",
        "/api/v1/tracking/watched",
    ] {
        let body = if route.ends_with("/watched") {
            r#"{"imdb_id":"tt0133093","media_type":"movie","title":"The Matrix","watched":true}"#
        } else {
            r#"{"imdb_id":"tt0133093","media_type":"movie","title":"The Matrix"}"#
        };
        let (status, _) = post_json(&h.router, route, body).await;
        assert_eq!(status, StatusCode::OK, "route {route}");
    }
}

#[tokio::test]
async fn providers_summarises_configured_sources() {
    let h = harness().await;

    // Unconfigured: no addons and TorBox absent.
    let (status, body) = get(&h.router, "/api/v1/providers").await;
    assert_eq!(status, StatusCode::OK);
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["addons"].as_array().unwrap().len(), 0);
    assert_eq!(v["torbox_configured"], false);

    providers::set_setting(&h.db, "stremio_addons", "https://torrentio.strem.fun/manifest.json")
        .await
        .unwrap();
    providers::set_setting(&h.db, "torbox_api_key", "super-secret")
        .await
        .unwrap();

    let (status, body) = get(&h.router, "/api/v1/providers").await;
    assert_eq!(status, StatusCode::OK);
    let v: Value = serde_json::from_slice(&body).unwrap();
    let addons = v["addons"].as_array().unwrap();
    assert_eq!(addons.len(), 1);
    assert_eq!(addons[0]["host"], "torrentio.strem.fun");
    assert_eq!(v["torbox_configured"], true);
    // Secrets must never be echoed back to the client.
    assert!(!String::from_utf8_lossy(&body).contains("super-secret"));
}

#[tokio::test]
async fn app_settings_round_trip() {
    let h = harness().await;

    // Empty to start.
    let (status, body) = get(&h.router, "/api/v1/settings").await;
    assert_eq!(status, StatusCode::OK);
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["settings"], serde_json::json!({}));

    // Upsert two keys.
    let (status, body) = put_json(
        &h.router,
        "/api/v1/settings",
        r#"{"theme":"nord","region":"US"}"#,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["settings"]["theme"], "nord");

    // They persist and are readable back.
    let (status, body) = get(&h.router, "/api/v1/settings").await;
    assert_eq!(status, StatusCode::OK);
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["settings"]["theme"], "nord");
    assert_eq!(v["settings"]["region"], "US");

    // A second write overwrites one key and leaves the other.
    let (status, _) = put_json(&h.router, "/api/v1/settings", r#"{"theme":"noir"}"#).await;
    assert_eq!(status, StatusCode::OK);
    let (_, body) = get(&h.router, "/api/v1/settings").await;
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["settings"]["theme"], "noir");
    assert_eq!(v["settings"]["region"], "US");
}

#[tokio::test]
async fn remote_room_returns_a_pairing_code() {
    let h = harness().await;

    let (status, body) = post_json(&h.router, "/api/v1/remote/room", "{}").await;
    assert_eq!(status, StatusCode::OK);
    let v: Value = serde_json::from_slice(&body).unwrap();
    let code = v["code"].as_str().unwrap().to_owned();
    assert_eq!(code.len(), 6);
    assert!(code.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit()));

    // Each TV session gets a distinct room.
    let (_, body) = post_json(&h.router, "/api/v1/remote/room", "{}").await;
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_ne!(v["code"].as_str().unwrap(), code);
}

#[tokio::test]
async fn remote_phone_page_is_served() {
    let h = harness().await;
    let (status, body) = get(&h.router, "/remote").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8_lossy(&body);
    assert!(html.contains("SwormHarbor Remote"));
    assert!(html.contains("/api/remote"));
}
