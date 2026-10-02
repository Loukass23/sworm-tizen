mod common;

use swormharbor_backend::providers::tvdb::{self, TvdbClient};

#[tokio::test]
async fn tvdb_serves_cached_episodes() {
    let harness = common::harness().await;

    let sample_episodes = vec![
        tvdb::TvdbEpisodeRecord {
            id: 101,
            name: Some("Pilot".to_owned()),
            season_number: 1,
            episode_number: 1,
            absolute_number: Some(1),
            aired: Some("2020-01-01".to_owned()),
            overview: Some("First episode".to_owned()),
            image: None,
            runtime: Some(45),
        },
        tvdb::TvdbEpisodeRecord {
            id: 102,
            name: Some("Second Episode".to_owned()),
            season_number: 1,
            episode_number: 2,
            absolute_number: Some(2),
            aired: Some("2020-01-08".to_owned()),
            overview: Some("Second episode".to_owned()),
            image: None,
            runtime: Some(45),
        },
    ];

    {
        let conn = harness.db.lock().await;
        let now = swormharbor_backend::db::now_ms();
        conn.execute(
            "INSERT INTO tvdb_episodes (tvdb_id, order_type, payload, cached_at) VALUES (12345, 'default', ?1, ?2)",
            rusqlite::params![serde_json::to_string(&sample_episodes).unwrap(), now],
        ).unwrap();
    }

    let client = TvdbClient::new(reqwest::Client::new(), None, None, harness.db.clone());
    let episodes = client.episodes_aired(12345).await.expect("cached aired episodes");

    assert_eq!(episodes.len(), 2);
    assert_eq!(episodes[0].name.as_deref(), Some("Pilot"));
    assert_eq!(episodes[0].season_number, 1);
    assert_eq!(episodes[0].episode_number, 1);
    assert_eq!(episodes[1].name.as_deref(), Some("Second Episode"));
}

#[tokio::test]
async fn tvdb_credentials_loads_from_provider_settings() {
    let harness = common::harness().await;

    let (key, jwt) = tvdb::tvdb_credentials(&harness.db, &harness.config).await;
    assert_eq!(key, None);
    assert_eq!(jwt, None);

    {
        let conn = harness.db.lock().await;
        conn.execute(
            "INSERT INTO provider_settings (key, value, updated_at) VALUES ('tvdb_api_key', 'my-tvdb-pin', 1000)",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO provider_settings (key, value, updated_at) VALUES ('tvdb_jwt_token', 'my-tvdb-jwt', 1000)",
            [],
        ).unwrap();
    }

    let (key_after, jwt_after) = tvdb::tvdb_credentials(&harness.db, &harness.config).await;
    assert_eq!(key_after, Some("my-tvdb-pin".to_owned()));
    assert_eq!(jwt_after, Some("my-tvdb-jwt".to_owned()));
}
