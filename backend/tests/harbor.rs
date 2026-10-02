mod common;

use axum::http::StatusCode;
use serde_json::Value;

#[tokio::test]
async fn detect_finds_harbor_backup_file() {
    let harness = common::harness().await;

    let (status, bytes) = common::get(&harness.router, "/api/v1/harbor/detect").await;
    assert_eq!(status, StatusCode::OK);

    let body: Value = serde_json::from_slice(&bytes).unwrap();
    let files = body["files"].as_array().expect("files array");
    assert!(!files.is_empty(), "expected harbor-backup file to be detected");
    assert!(files.iter().any(|f| f["name"].as_str().unwrap().ends_with(".harbx")));
}

#[tokio::test]
async fn import_raw_harbor_backup() {
    let harness = common::harness().await;

    let sample_harbx = serde_json::json!({
        "format": "harbor-backup",
        "version": 1,
        "exportedAt": "2026-10-01T10:00:00.000Z",
        "data": {
            "harbor.settings": serde_json::to_string(&serde_json::json!({
                "tbKey": "tb-test-token-1234",
                "tmdbKey": "tmdb-test-key",
                "tvdbKey": "tvdb-test-key",
                "region": "FR",
                "showImdbBadge": true
            })).unwrap(),
            "harbor.tvsettings.v1.default": serde_json::to_string(&serde_json::json!({
                "theme": { "id": "nordic", "tokens": { "--color-accent": "#88c0d0" } },
                "playerlayout": { "subLookSize": "110", "subLookTint": "Yellow" }
            })).unwrap(),
            "harbor.installed-addons.default": serde_json::to_string(&serde_json::json!([
                {
                    "transportUrl": "https://torrentio.strem.fun/manifest.json"
                },
                {
                    "transportUrl": "https://mediafusion.elfhosted.com"
                }
            ])).unwrap(),
            "harbor.favorites.v1.default": serde_json::to_string(&serde_json::json!([
                {
                    "id": "tt1234567",
                    "type": "movie",
                    "name": "Test Favorite Movie",
                    "poster": "https://example.com/poster.jpg",
                    "addedAt": 1789943951765i64
                }
            ])).unwrap(),
            "harbor.resume": serde_json::to_string(&serde_json::json!({
                "tt9999999": { "ms": 120000, "pct": 0.5, "t": 1789941649576i64 },
                "tt8888888|s2e5": { "ms": 300000, "pct": 0.25, "t": 1789941649576i64 }
            })).unwrap(),
            "harbor.watchlist.v1.default": serde_json::to_string(&serde_json::json!([
                {
                    "id": "tt7777777",
                    "name": "Watchlist Series",
                    "type": "series",
                    "imdbId": "tt7777777"
                }
            ])).unwrap(),
            "harbor.anilist.session.v1.default": serde_json::to_string(&serde_json::json!({
                "accessToken": "anilist-secret-token"
            })).unwrap()
        }
    });

    let (status, bytes) = common::post_json(
        &harness.router,
        "/api/v1/harbor/import",
        &serde_json::to_string(&serde_json::json!({
            "raw_json": serde_json::to_string(&sample_harbx).unwrap()
        })).unwrap(),
    ).await;

    assert_eq!(status, StatusCode::OK);
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(body["success"], true);
    assert!(body["imported"]["settings"].as_u64().unwrap() >= 4);
    assert_eq!(body["imported"]["addons"], 2);
    assert_eq!(body["imported"]["favorites"], 1);
    assert_eq!(body["imported"]["resume"], 2);
    assert_eq!(body["imported"]["watchlist"], 1);
    assert_eq!(body["imported"]["api_keys"], 3);
    assert_eq!(body["imported"]["tracking_sessions"], 1);

    // Verify database contents
    let conn = harness.db.lock().await;

    // Settings
    let theme: String = conn.query_row(
        "SELECT value FROM app_settings WHERE key = 'theme'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(theme, "nordic");

    let sub_size: String = conn.query_row(
        "SELECT value FROM app_settings WHERE key = 'subtitle.subLookSize'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(sub_size, "110");

    // Provider settings
    let tb_key: String = conn.query_row(
        "SELECT value FROM provider_settings WHERE key = 'torbox_api_key'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(tb_key, "tb-test-token-1234");

    let stremio_addons: String = conn.query_row(
        "SELECT value FROM provider_settings WHERE key = 'stremio_addons'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert!(stremio_addons.contains("https://torrentio.strem.fun"));
    assert!(stremio_addons.contains("https://mediafusion.elfhosted.com"));

    // Favorites
    let fav_count: i64 = conn.query_row(
        "SELECT count(*) FROM catalog_favorites WHERE imdb_id = 'tt1234567'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(fav_count, 1);

    // Resume
    let resume_movie: i64 = conn.query_row(
        "SELECT position_ms FROM catalog_progress WHERE key = 'tt9999999'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(resume_movie, 120000);

    let resume_series: (i64, i64) = conn.query_row(
        "SELECT season, episode FROM catalog_progress WHERE key = 'tt8888888:2:5'",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    ).unwrap();
    assert_eq!(resume_series, (2, 5));

    // Watchlist
    let watchlist_count: i64 = conn.query_row(
        "SELECT count(*) FROM catalog_watchlist WHERE imdb_id = 'tt7777777'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(watchlist_count, 1);

    // OAuth token
    let anilist_token: String = conn.query_row(
        "SELECT value FROM provider_settings WHERE key = 'anilist_access_token'",
        [],
        |r| r.get(0),
    ).unwrap();
    assert_eq!(anilist_token, "anilist-secret-token");
}

#[tokio::test]
async fn export_generates_valid_harbor_backup() {
    let harness = common::harness().await;

    // Seed some settings and favorites
    {
        let conn = harness.db.lock().await;
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at) VALUES ('theme', 'cool-grey', 1000)",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO catalog_favorites (key, imdb_id, media_type, title, poster_url, created_at) \
             VALUES ('tt1111111', 'tt1111111', 'movie', 'Export Test Movie', 'https://poster.jpg', 2000)",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO catalog_progress (key, imdb_id, media_type, title, position_ms, duration_ms, completed, season, episode, updated_at) \
             VALUES ('tt2222222:1:3', 'tt2222222', 'series', 'tt2222222:1:3', 50000, 100000, 0, 1, 3, 3000)",
            [],
        ).unwrap();
    }

    let (status, bytes) = common::get(&harness.router, "/api/v1/harbor/export").await;
    assert_eq!(status, StatusCode::OK);

    let export: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(export["format"], "harbor-backup");
    assert_eq!(export["version"], 1);
    assert!(export["data"]["harbor.settings"].is_string());
    assert!(export["data"]["harbor.favorites.v1.default"].is_string());
    assert!(export["data"]["harbor.resume"].is_string());

    let resume_str = export["data"]["harbor.resume"].as_str().unwrap();
    assert!(resume_str.contains("tt2222222|s1e3"));
}

#[tokio::test]
async fn import_large_harbor_backup_file() {
    let harness = common::harness().await;

    // Read the actual 4.3MB backup file
    let path = std::path::Path::new("harbor-backup/harbor-backup-2026-10-01.harbx");
    if !path.exists() {
        return;
    }
    let content = std::fs::read_to_string(path).expect("read backup file");

    let (status, bytes) = common::post_json(&harness.router, "/api/v1/harbor/import", &content).await;
    assert_eq!(status, StatusCode::OK);

    let res: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(res["success"], true);
    let imported = &res["imported"];
    println!("Imported from 4.3MB backup: {imported:?}");
    assert!(imported["settings"].as_u64().unwrap_or(0) > 0 || imported["addons"].as_u64().unwrap_or(0) > 0 || imported["resume"].as_u64().unwrap_or(0) > 0);
}

