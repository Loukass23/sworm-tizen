//! TorBox debrid client.
//!
//! Pipeline:
//! 1. Submit a magnet/info hash via `torrents/createtorrent` (or locate the
//!    existing torrent when it is already in the account).
//! 2. Poll `torrents/mylist` until the torrent is ready, bounded by a timeout so
//!    the HTTP request can never be held open indefinitely.
//! 3. Pick the **largest video file** from the torrent's file list (never a
//!    hardcoded `file_id=0`, which could be a sample or a subtitle).
//! 4. Request the direct download link via `torrents/requestdl` for that file.

use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use serde_json::Value;

use super::{magnet_from_hash, DebridProvider, HttpTransport, ProviderError, ProviderResult, StreamEntry};

pub const DEFAULT_BASE_URL: &str = "https://api.torbox.app/v1/api";
/// How long to wait for an uncached torrent to become ready before giving up.
pub const DEFAULT_READY_TIMEOUT: Duration = Duration::from_secs(10);
pub const DEFAULT_POLL_INTERVAL: Duration = Duration::from_millis(1500);

/// Extensions we consider playable media when selecting the torrent's file.
const VIDEO_EXTENSIONS: &[&str] = &["mkv", "mp4", "webm", "m4v", "mov", "avi", "ts"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TorrentFile {
    pub id: i64,
    pub name: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TorrentInfo {
    pub ready: bool,
    pub files: Vec<TorrentFile>,
}

pub struct TorBox {
    transport: Arc<dyn HttpTransport>,
    api_key: String,
    base_url: String,
    ready_timeout: Duration,
    poll_interval: Duration,
}

impl TorBox {
    pub fn new(api_key: impl Into<String>, transport: Arc<dyn HttpTransport>) -> Self {
        Self {
            transport,
            api_key: api_key.into(),
            base_url: DEFAULT_BASE_URL.to_owned(),
            ready_timeout: DEFAULT_READY_TIMEOUT,
            poll_interval: DEFAULT_POLL_INTERVAL,
        }
    }

    #[allow(dead_code)]
    pub fn with_base_url(mut self, base_url: impl Into<String>) -> Self {
        self.base_url = base_url.into();
        self
    }

    /// Override the readiness polling cadence (used by tests to run instantly).
    pub fn with_polling(mut self, poll_interval: Duration, ready_timeout: Duration) -> Self {
        self.poll_interval = poll_interval;
        self.ready_timeout = ready_timeout;
        self
    }

    async fn create_torrent(&self, magnet: &str) -> ProviderResult<i64> {
        let url = format!("{}/torrents/createtorrent", self.base_url);
        // TorBox requires `multipart/form-data` here (the endpoint also accepts a
        // torrent-file upload); a JSON body is rejected with a 400. `seed=1` is
        // TorBox's "auto" seeding mode (2=seed, 3=do not seed).
        let form = vec![
            ("magnet", magnet.to_owned()),
            ("seed", "1".to_owned()),
        ];

        let json = self.transport.post_form(&url, Some(&self.api_key), &form).await?;

        if json.get("success").and_then(|v| v.as_bool()) != Some(true) {
            let detail = json
                .get("detail")
                .or_else(|| json.get("error"))
                .and_then(|v| v.as_str())
                .unwrap_or("torrent creation failed");
            return Err(ProviderError::Debrid(detail.to_owned()));
        }

        json.pointer("/data/torrent_id")
            .and_then(|v| v.as_i64())
            .or_else(|| json.pointer("/data/id").and_then(|v| v.as_i64()))
            .ok_or_else(|| ProviderError::Parse("missing torrent_id".to_owned()))
    }

    /// Create the torrent, or locate it by hash when TorBox reports that it
    /// already exists (a re-resolve of the same release).
    async fn create_or_find_torrent(
        &self,
        magnet: &str,
        info_hash: Option<&str>,
    ) -> ProviderResult<i64> {
        match self.create_torrent(magnet).await {
            Ok(id) => Ok(id),
            Err(ProviderError::Debrid(detail)) if detail.to_lowercase().contains("already") => {
                if let Some(hash) = info_hash
                    && let Some(id) = self.find_torrent_id_by_hash(hash).await?
                {
                    return Ok(id);
                }
                Err(ProviderError::Debrid(detail))
            }
            Err(other) => Err(other),
        }
    }

    async fn find_torrent_id_by_hash(&self, hash: &str) -> ProviderResult<Option<i64>> {
        let url = format!("{}/torrents/mylist?bypass_cache=true", self.base_url);
        let json = self.transport.get_json(&url, Some(&self.api_key)).await?;
        Ok(find_torrent_by_hash(json.get("data"), hash))
    }

    async fn torrent_info(&self, torrent_id: i64) -> ProviderResult<TorrentInfo> {
        let url = format!(
            "{}/torrents/mylist?id={}&bypass_cache=true",
            self.base_url, torrent_id
        );
        let json = self.transport.get_json(&url, Some(&self.api_key)).await?;
        let torrent = extract_torrent(json.get("data"), torrent_id)
            .ok_or_else(|| ProviderError::Parse(format!("torrent {torrent_id} not found")))?;
        Ok(parse_torrent_info(torrent))
    }

    /// Poll until the torrent is ready or the deadline passes.
    async fn wait_until_ready(&self, torrent_id: i64) -> ProviderResult<TorrentInfo> {
        let deadline = Instant::now() + self.ready_timeout;
        loop {
            let info = self.torrent_info(torrent_id).await?;
            if info.ready {
                return Ok(info);
            }
            if Instant::now() >= deadline {
                return Err(ProviderError::Unavailable(format!(
                    "torrent {torrent_id} is not ready within {}s (still downloading or queued)",
                    self.ready_timeout.as_secs()
                )));
            }
            tokio::time::sleep(self.poll_interval).await;
        }
    }

    async fn request_download_url(&self, torrent_id: i64, file_id: i64) -> ProviderResult<String> {
        let url = format!(
            "{}/torrents/requestdl?torrent_id={}&token={}&file_id={}&zip_link=false&torrent_file=false",
            self.base_url, torrent_id, self.api_key, file_id
        );

        let json = self.transport.get_json(&url, Some(&self.api_key)).await?;

        let data = json
            .get("data")
            .ok_or_else(|| ProviderError::Parse("missing `data`".to_owned()))?;

        if let Some(url) = data.as_str() {
            return Ok(url.to_owned());
        }

        data.get("url")
            .and_then(|v| v.as_str())
            .map(str::to_owned)
            .ok_or_else(|| ProviderError::Parse("missing download url".to_owned()))
    }
}

#[async_trait]
impl DebridProvider for TorBox {
    fn id(&self) -> &'static str {
        "torbox"
    }

    async fn resolve(&self, entry: &StreamEntry) -> ProviderResult<String> {
        let magnet = if let Some(magnet) = &entry.magnet {
            magnet.clone()
        } else if let Some(hash) = &entry.info_hash {
            magnet_from_hash(hash)
        } else {
            return Err(ProviderError::Config(
                "entry has neither a magnet nor an info hash".to_owned(),
            ));
        };

        let torrent_id = self
            .create_or_find_torrent(&magnet, entry.info_hash.as_deref())
            .await?;
        let info = self.wait_until_ready(torrent_id).await?;
        let file = select_largest_video(&info.files).ok_or_else(|| {
            ProviderError::Debrid(format!("no video file found in torrent {torrent_id}"))
        })?;

        self.request_download_url(torrent_id, file.id).await
    }
}

/// Pick the largest playable video file (ignoring samples, artwork, subtitles).
pub fn select_largest_video(files: &[TorrentFile]) -> Option<&TorrentFile> {
    files
        .iter()
        .filter(|file| is_video(&file.name))
        .max_by_key(|file| file.size)
}

fn is_video(name: &str) -> bool {
    std::path::Path::new(name)
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| VIDEO_EXTENSIONS.contains(&ext.to_lowercase().as_str()))
        .unwrap_or(false)
}

/// Locate a torrent id by info hash within a `mylist` payload (array or object).
fn find_torrent_by_hash(data: Option<&Value>, hash: &str) -> Option<i64> {
    let items: Vec<&Value> = match data? {
        Value::Array(items) => items.iter().collect(),
        object @ Value::Object(_) => vec![object],
        _ => return None,
    };

    items.into_iter().find_map(|torrent| {
        let found = torrent.get("hash").and_then(|v| v.as_str())?;
        found
            .eq_ignore_ascii_case(hash)
            .then(|| torrent.get("id").and_then(|v| v.as_i64()))
            .flatten()
    })
}

/// Extract the torrent from a `mylist?id=…` payload, tolerating either a single
/// object or an array.
fn extract_torrent(data: Option<&Value>, torrent_id: i64) -> Option<&Value> {
    match data? {
        Value::Array(items) => items
            .iter()
            .find(|torrent| torrent.get("id").and_then(|v| v.as_i64()) == Some(torrent_id))
            .or_else(|| (items.len() == 1).then(|| &items[0])),
        object @ Value::Object(_) => Some(object),
        _ => None,
    }
}

fn parse_torrent_info(torrent: &Value) -> TorrentInfo {
    let state = torrent
        .get("download_state")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_lowercase();
    let cached = torrent.get("cached").and_then(|v| v.as_bool()).unwrap_or(false);
    let present = torrent
        .get("download_present")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let finished = torrent
        .get("download_finished")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let ready = cached
        || present
        || finished
        || matches!(state.as_str(), "downloaded" | "cached" | "uploading" | "completed");

    let files = torrent
        .get("files")
        .and_then(|v| v.as_array())
        .map(|files| files.iter().filter_map(parse_file).collect())
        .unwrap_or_default();

    TorrentInfo { ready, files }
}

fn parse_file(value: &Value) -> Option<TorrentFile> {
    let id = value.get("id").and_then(|v| v.as_i64())?;
    let name = value
        .get("name")
        .or_else(|| value.get("short_name"))
        .and_then(|v| v.as_str())?
        .to_owned();
    let size = value.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
    Some(TorrentFile { id, name, size })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn entry() -> StreamEntry {
        StreamEntry {
            url: None,
            info_hash: Some("abc".to_owned()),
            magnet: None,
            name: None,
            description: None,
            quality: None,
            addon_id: None,
            addon_name: None,
        }
    }

    /// `createtorrent` succeeds; `mylist` reports ready with a mixed file list;
    /// `requestdl` echoes the chosen `file_id` so the test can assert on it.
    struct FileSelectionTransport;

    #[async_trait]
    impl HttpTransport for FileSelectionTransport {
        async fn post_form(
            &self,
            url: &str,
            token: Option<&str>,
            _form: &[(&str, String)],
        ) -> ProviderResult<Value> {
            self.post_json(url, token, &Value::Null).await
        }

        async fn get_json(&self, url: &str, _token: Option<&str>) -> ProviderResult<Value> {
            if url.contains("/torrents/mylist") {
                Ok(json!({
                    "success": true,
                    "data": {
                        "id": 7,
                        "download_present": true,
                        "files": [
                            { "id": 0, "name": "release.nfo", "size": 10 },
                            { "id": 1, "name": "sample.mkv", "size": 100 },
                            { "id": 2, "name": "Movie.2160p.mp4", "size": 5000 }
                        ]
                    }
                }))
            } else if url.contains("/torrents/requestdl") {
                let file_id = file_id_from_url(url);
                Ok(json!({ "success": true, "data": format!("https://cdn.example/dl?file_id={file_id}") }))
            } else {
                Err(ProviderError::NotFound)
            }
        }

        async fn post_json(
            &self,
            _url: &str,
            _token: Option<&str>,
            _body: &Value,
        ) -> ProviderResult<Value> {
            Ok(json!({ "success": true, "data": { "torrent_id": 7 } }))
        }
    }

    fn file_id_from_url(url: &str) -> String {
        url.split("file_id=")
            .nth(1)
            .and_then(|rest| rest.split('&').next())
            .unwrap_or("none")
            .to_owned()
    }

    #[tokio::test]
    async fn selects_largest_video_file_not_index_zero() {
        let torbox = TorBox::new("key", Arc::new(FileSelectionTransport));
        let url = torbox.resolve(&entry()).await.unwrap();
        assert!(
            url.ends_with("file_id=2"),
            "expected the largest video file (id 2), got {url}"
        );
    }

    #[test]
    fn select_largest_video_ignores_non_video_and_picks_largest() {
        let files = vec![
            TorrentFile { id: 0, name: "cover.jpg".to_owned(), size: 9999 },
            TorrentFile { id: 1, name: "ep.mkv".to_owned(), size: 100 },
            TorrentFile { id: 2, name: "ep2.mp4".to_owned(), size: 500 },
        ];
        assert_eq!(select_largest_video(&files).unwrap().id, 2);
        assert!(select_largest_video(&[TorrentFile {
            id: 0,
            name: "info.nfo".to_owned(),
            size: 1
        }])
        .is_none());
    }

    /// Not ready on the first read, ready on the second.
    struct PollingTransport {
        reads: AtomicUsize,
    }

    #[async_trait]
    impl HttpTransport for PollingTransport {
        async fn post_form(
            &self,
            url: &str,
            token: Option<&str>,
            _form: &[(&str, String)],
        ) -> ProviderResult<Value> {
            self.post_json(url, token, &Value::Null).await
        }

        async fn get_json(&self, url: &str, _token: Option<&str>) -> ProviderResult<Value> {
            if url.contains("/torrents/mylist") {
                let read = self.reads.fetch_add(1, Ordering::SeqCst);
                let ready = read >= 1;
                Ok(json!({
                    "success": true,
                    "data": {
                        "id": 7,
                        "download_present": ready,
                        "download_state": if ready { "downloaded" } else { "downloading" },
                        "files": [{ "id": 3, "name": "episode.mkv", "size": 900 }]
                    }
                }))
            } else if url.contains("/torrents/requestdl") {
                Ok(json!({ "success": true, "data": "https://cdn.example/dl?file_id=3" }))
            } else {
                Err(ProviderError::NotFound)
            }
        }

        async fn post_json(
            &self,
            _url: &str,
            _token: Option<&str>,
            _body: &Value,
        ) -> ProviderResult<Value> {
            Ok(json!({ "success": true, "data": { "torrent_id": 7 } }))
        }
    }

    #[tokio::test]
    async fn polls_until_the_torrent_is_ready() {
        let transport = Arc::new(PollingTransport {
            reads: AtomicUsize::new(0),
        });
        let torbox = TorBox::new("key", transport.clone())
            .with_polling(Duration::from_millis(2), Duration::from_secs(2));

        let url = torbox.resolve(&entry()).await.unwrap();
        assert!(url.ends_with("file_id=3"));
        assert!(
            transport.reads.load(Ordering::SeqCst) >= 2,
            "should have polled more than once"
        );
    }

    /// Never ready: the poll must give up rather than hang.
    struct NotReadyTransport;

    #[async_trait]
    impl HttpTransport for NotReadyTransport {
        async fn post_form(
            &self,
            url: &str,
            token: Option<&str>,
            _form: &[(&str, String)],
        ) -> ProviderResult<Value> {
            self.post_json(url, token, &Value::Null).await
        }

        async fn get_json(&self, url: &str, _token: Option<&str>) -> ProviderResult<Value> {
            if url.contains("/torrents/mylist") {
                Ok(json!({
                    "success": true,
                    "data": {
                        "id": 7,
                        "download_present": false,
                        "download_state": "downloading",
                        "files": [{ "id": 3, "name": "episode.mkv", "size": 900 }]
                    }
                }))
            } else {
                Err(ProviderError::NotFound)
            }
        }

        async fn post_json(
            &self,
            _url: &str,
            _token: Option<&str>,
            _body: &Value,
        ) -> ProviderResult<Value> {
            Ok(json!({ "success": true, "data": { "torrent_id": 7 } }))
        }
    }

    #[tokio::test]
    async fn times_out_gracefully_when_never_ready() {
        let torbox = TorBox::new("key", Arc::new(NotReadyTransport))
            .with_polling(Duration::from_millis(1), Duration::ZERO);

        let error = torbox.resolve(&entry()).await.unwrap_err();
        assert!(
            matches!(error, ProviderError::Unavailable(_)),
            "expected Unavailable, got {error:?}"
        );
    }

    /// `createtorrent` reports the torrent already exists; the client must find
    /// it by hash and continue instead of failing.
    struct AlreadyExistsTransport;

    #[async_trait]
    impl HttpTransport for AlreadyExistsTransport {
        async fn post_form(
            &self,
            url: &str,
            token: Option<&str>,
            _form: &[(&str, String)],
        ) -> ProviderResult<Value> {
            self.post_json(url, token, &Value::Null).await
        }

        async fn get_json(&self, url: &str, _token: Option<&str>) -> ProviderResult<Value> {
            if url.contains("/torrents/mylist") {
                if url.contains("id=") {
                    Ok(json!({
                        "success": true,
                        "data": { "id": 9, "download_present": true,
                            "files": [{ "id": 4, "name": "movie.mkv", "size": 123 }] }
                    }))
                } else {
                    Ok(json!({
                        "success": true,
                        "data": [{ "id": 9, "hash": "abc", "download_present": true }]
                    }))
                }
            } else if url.contains("/torrents/requestdl") {
                Ok(json!({ "success": true, "data": "https://cdn.example/dl?file_id=4" }))
            } else {
                Err(ProviderError::NotFound)
            }
        }

        async fn post_json(
            &self,
            _url: &str,
            _token: Option<&str>,
            _body: &Value,
        ) -> ProviderResult<Value> {
            Ok(json!({
                "success": false,
                "detail": "Torrent already exists in your downloads",
                "error": "TORRENT_ALREADY_EXISTS"
            }))
        }
    }

    #[tokio::test]
    async fn recovers_when_torrent_already_exists() {
        let torbox = TorBox::new("key", Arc::new(AlreadyExistsTransport))
            .with_polling(Duration::from_millis(1), Duration::from_secs(1));
        let url = torbox.resolve(&entry()).await.unwrap();
        assert!(url.ends_with("file_id=4"));
    }

    #[test]
    fn find_torrent_by_hash_handles_array_payload() {
        let data = json!([
            { "id": 1, "hash": "DEADBEEF" },
            { "id": 2, "hash": "ABC" }
        ]);
        assert_eq!(find_torrent_by_hash(Some(&data), "abc"), Some(2));
        assert_eq!(find_torrent_by_hash(Some(&data), "missing"), None);
    }

    /// Captures the multipart form sent to `createtorrent`, so the test can
    /// assert the bare info hash was formatted into a magnet URI before dispatch.
    struct MagnetFormatTransport {
        captured: std::sync::Mutex<Option<String>>,
    }

    #[async_trait]
    impl HttpTransport for MagnetFormatTransport {
        async fn get_json(&self, url: &str, _token: Option<&str>) -> ProviderResult<Value> {
            if url.contains("/torrents/mylist") {
                Ok(json!({
                    "success": true,
                    "data": {
                        "id": 7,
                        "download_present": true,
                        "files": [{ "id": 1, "name": "movie.mkv", "size": 100 }]
                    }
                }))
            } else if url.contains("/torrents/requestdl") {
                Ok(json!({ "success": true, "data": "https://cdn.example/dl?file_id=1" }))
            } else {
                Err(ProviderError::NotFound)
            }
        }

        async fn post_json(
            &self,
            _url: &str,
            _token: Option<&str>,
            _body: &Value,
        ) -> ProviderResult<Value> {
            unreachable!("create_torrent now dispatches multipart form data")
        }

        async fn post_form(
            &self,
            _url: &str,
            _token: Option<&str>,
            form: &[(&str, String)],
        ) -> ProviderResult<Value> {
            let magnet = form
                .iter()
                .find(|(key, _)| *key == "magnet")
                .map(|(_, value)| value.clone());
            *self.captured.lock().unwrap() = magnet;
            Ok(json!({ "success": true, "data": { "torrent_id": 7 } }))
        }
    }

    #[tokio::test]
    async fn raw_info_hash_is_formatted_into_a_magnet_uri_before_dispatch() {
        let transport = Arc::new(MagnetFormatTransport {
            captured: std::sync::Mutex::new(None),
        });
        let torbox = TorBox::new("key", transport.clone());

        let entry = StreamEntry {
            url: None,
            info_hash: Some("ABC123".to_owned()),
            magnet: None,
            name: None,
            description: None,
            quality: None,
            addon_id: None,
            addon_name: None,
        };

        let url = torbox.resolve(&entry).await.unwrap();
        assert!(url.ends_with("file_id=1"));

        let magnet = transport
            .captured
            .lock()
            .unwrap()
            .clone()
            .expect("createtorrent must receive a magnet field");
        assert_eq!(magnet, "magnet:?xt=urn:btih:abc123");
        assert_ne!(magnet, "ABC123", "the raw hash must never be sent");
    }
}
