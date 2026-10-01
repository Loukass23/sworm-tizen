//! SwormHarbor on-device stream ranking engine (WebAssembly).
//!
//! The `parser`, `trust`, `scoring` and `types` modules are ported near-verbatim
//! from [`harbor-core`](https://github.com/harborstremio/harbor) (MIT License,
//! Copyright (c) 2026 Harbor). The upstream crate exposes the same pipeline via
//! `wasm-bindgen`; here it is exposed through a dependency-free JSON ABI so the
//! module builds with only `cargo build --target wasm32-unknown-unknown` (no
//! `wasm-bindgen`/`wasm-pack` toolchain required), matching SwormHarbor's existing
//! WASM build (`client/scripts/build-wasm.mjs`).
//!
//! # ABI
//!
//! All exports take a pointer/length pair describing a UTF-8 JSON request in
//! linear memory and return a pointer to a length-prefixed response:
//!
//! ```text
//! response := u32_le(payload_len) || payload_utf8_json
//! payload  := { "ok": true, "value": <T> } | { "ok": false, "error": "<msg>" }
//! ```
//!
//! Memory is managed by the host: allocate request buffers with
//! [`swormharbor_alloc`], free every buffer (request and response) with
//! [`swormharbor_dealloc`] using its exact byte length. The host must provide the
//! `env.swormharbor_now_ms` import (the module has no clock on `wasm32-unknown-unknown`).
//!
//! The pipeline mirrors Harbor's `runPipelinePure`:
//! `parseStreams -> applyTrust -> computeCorpusStats -> scoreStream -> rankAndPick`.

pub mod parser;
pub mod scoring;
pub mod trust;
pub mod types;

pub use types::*;

use serde::{Deserialize, Serialize};

// ---------------------------------------------------------------------------
// Host-provided clock
// ---------------------------------------------------------------------------

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
unsafe extern "C" {
    /// Wall-clock time in milliseconds since the Unix epoch, provided by the
    /// host import object (`Date.now()` in JS).
    fn swormharbor_now_ms() -> f64;
}

/// Current time in milliseconds since the Unix epoch.
#[cfg(target_arch = "wasm32")]
pub(crate) fn now_ms() -> f64 {
    // SAFETY: `swormharbor_now_ms` is supplied by the host at instantiation time.
    unsafe { swormharbor_now_ms() }
}

/// Current time in milliseconds since the Unix epoch (native, for tests).
#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn now_ms() -> f64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

// ---------------------------------------------------------------------------
// Linear-memory helpers
// ---------------------------------------------------------------------------

fn leak_boxed(mut bytes: Box<[u8]>) -> *mut u8 {
    let ptr = bytes.as_mut_ptr();
    std::mem::forget(bytes);
    ptr
}

/// Free a buffer previously returned by [`swormharbor_alloc`] or an export.
///
/// # Safety
/// `ptr`/`len` must describe a buffer allocated by this module and not yet freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn swormharbor_dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() {
        return;
    }
    // SAFETY: caller guarantees the pointer/length pair came from this module.
    drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)) });
}

/// Allocate `len` zeroed bytes for a request buffer. Free with [`swormharbor_dealloc`].
#[unsafe(no_mangle)]
pub extern "C" fn swormharbor_alloc(len: usize) -> *mut u8 {
    leak_boxed(vec![0u8; len].into_boxed_slice())
}

/// Read a caller-owned input buffer.
///
/// # Safety
/// `ptr`/`len` must describe a valid, readable buffer.
unsafe fn read_input(ptr: *const u8, len: usize) -> Vec<u8> {
    if ptr.is_null() || len == 0 {
        return Vec::new();
    }
    // SAFETY: caller guarantees `ptr`/`len` describe valid memory.
    unsafe { std::slice::from_raw_parts(ptr, len).to_vec() }
}

/// Wrap a JSON payload in the `u32_le(len) || bytes` response frame.
fn write_output(payload: Vec<u8>) -> *mut u8 {
    let len = payload.len();
    let mut out = Vec::with_capacity(len + 4);
    out.extend_from_slice(&(len as u32).to_le_bytes());
    out.extend_from_slice(&payload);
    leak_boxed(out.into_boxed_slice())
}

// ---------------------------------------------------------------------------
// Response envelope
// ---------------------------------------------------------------------------

#[derive(Serialize)]
struct OkEnvelope<T> {
    ok: bool,
    value: T,
}

#[derive(Serialize)]
struct ErrEnvelope {
    ok: bool,
    error: String,
}

fn encode_ok<T: Serialize>(value: T) -> Vec<u8> {
    match serde_json::to_vec(&OkEnvelope { ok: true, value }) {
        Ok(bytes) => bytes,
        Err(error) => encode_err(format!("failed to serialize response: {error}")),
    }
}

fn encode_err(message: String) -> Vec<u8> {
    serde_json::to_vec(&ErrEnvelope { ok: false, error: message })
        .unwrap_or_else(|_| br#"{"ok":false,"error":"failed to serialize error"}"#.to_vec())
}

// ---------------------------------------------------------------------------
// CorpusStats is not serde-derived upstream; mirror it for the wire format.
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CorpusStatsJson {
    days_since_release: Option<f64>,
    trusted_tracked_fraction: f64,
    theater_capture_fraction: f64,
    webish_fraction: f64,
    trusted_tracked_count: usize,
    median_size: Option<u64>,
    p90_size: Option<u64>,
    p10_seeders: Option<u32>,
    p90_seeders: Option<u32>,
}

impl From<scoring::CorpusStats> for CorpusStatsJson {
    fn from(stats: scoring::CorpusStats) -> Self {
        Self {
            days_since_release: stats.days_since_release,
            trusted_tracked_fraction: stats.trusted_tracked_fraction,
            theater_capture_fraction: stats.theater_capture_fraction,
            webish_fraction: stats.webish_fraction,
            trusted_tracked_count: stats.trusted_tracked_count,
            median_size: stats.median_size,
            p90_size: stats.p90_size,
            p10_seeders: stats.p10_seeders,
            p90_seeders: stats.p90_seeders,
        }
    }
}

impl From<CorpusStatsJson> for scoring::CorpusStats {
    fn from(stats: CorpusStatsJson) -> Self {
        Self {
            days_since_release: stats.days_since_release,
            trusted_tracked_fraction: stats.trusted_tracked_fraction,
            theater_capture_fraction: stats.theater_capture_fraction,
            webish_fraction: stats.webish_fraction,
            trusted_tracked_count: stats.trusted_tracked_count,
            median_size: stats.median_size,
            p90_size: stats.p90_size,
            p10_seeders: stats.p10_seeders,
            p90_seeders: stats.p90_seeders,
        }
    }
}

// ---------------------------------------------------------------------------
// Pipeline exports
// ---------------------------------------------------------------------------

/// Parse raw addon `Stream[]` JSON into `ParsedStream[]` JSON.
///
/// # Safety
/// `ptr`/`len` must describe a valid input buffer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn swormharbor_parse_streams(ptr: *const u8, len: usize) -> *mut u8 {
    let input = unsafe { read_input(ptr, len) };
    write_output(parse_streams_impl(&input))
}

fn parse_streams_impl(input: &[u8]) -> Vec<u8> {
    match serde_json::from_slice::<Vec<Stream>>(input) {
        Ok(streams) => {
            let parsed: Vec<ParsedStream> =
                streams.into_iter().map(parser::parse_stream).collect();
            encode_ok(parsed)
        }
        Err(error) => encode_err(format!("invalid streams: {error}")),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrustRequest {
    #[serde(default)]
    streams: Vec<ParsedStream>,
    #[serde(default)]
    opts: TrustOptions,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TrustResponse {
    keep: Vec<ParsedStream>,
    rejected: Vec<Rejection>,
}

/// Filter `ParsedStream[]` through the trust gate.
///
/// Request: `{ "streams": ParsedStream[], "opts": TrustOptions }`
/// Response: `{ "keep": ParsedStream[], "rejected": Rejection[] }`
///
/// # Safety
/// `ptr`/`len` must describe a valid input buffer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn swormharbor_apply_trust(ptr: *const u8, len: usize) -> *mut u8 {
    let input = unsafe { read_input(ptr, len) };
    write_output(apply_trust_impl(&input))
}

fn apply_trust_impl(input: &[u8]) -> Vec<u8> {
    match serde_json::from_slice::<TrustRequest>(input) {
        Ok(request) => {
            let result = trust::apply_trust(request.streams, &request.opts);
            encode_ok(TrustResponse {
                keep: result.keep,
                rejected: result.rejected,
            })
        }
        Err(error) => encode_err(format!("invalid trust request: {error}")),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CorpusRequest {
    #[serde(default)]
    streams: Vec<ParsedStream>,
    #[serde(default)]
    opts: ScoreOptions,
}

/// Compute corpus-wide statistics needed to score individual streams.
///
/// Request: `{ "streams": ParsedStream[], "opts": ScoreOptions }`
/// Response: `CorpusStats`
///
/// # Safety
/// `ptr`/`len` must describe a valid input buffer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn swormharbor_compute_corpus_stats(ptr: *const u8, len: usize) -> *mut u8 {
    let input = unsafe { read_input(ptr, len) };
    write_output(compute_corpus_stats_impl(&input))
}

fn compute_corpus_stats_impl(input: &[u8]) -> Vec<u8> {
    match serde_json::from_slice::<CorpusRequest>(input) {
        Ok(request) => {
            let stats = scoring::compute_corpus_stats(&request.streams, &request.opts);
            encode_ok(CorpusStatsJson::from(stats))
        }
        Err(error) => encode_err(format!("invalid corpus request: {error}")),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ScoreRequest {
    parsed: ParsedStream,
    #[serde(default)]
    opts: ScoreOptions,
    #[serde(default)]
    corpus: Option<CorpusStatsJson>,
}

/// Score one parsed stream given options + corpus stats.
///
/// Request: `{ "parsed": ParsedStream, "opts": ScoreOptions, "corpus"?: CorpusStats }`
/// Response: `ScoredStream`
///
/// # Safety
/// `ptr`/`len` must describe a valid input buffer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn swormharbor_score_stream(ptr: *const u8, len: usize) -> *mut u8 {
    let input = unsafe { read_input(ptr, len) };
    write_output(score_stream_impl(&input))
}

fn score_stream_impl(input: &[u8]) -> Vec<u8> {
    match serde_json::from_slice::<ScoreRequest>(input) {
        Ok(request) => {
            let corpus = request
                .corpus
                .map(scoring::CorpusStats::from)
                .unwrap_or_default();
            let scored = scoring::score_stream(request.parsed, &request.opts, &corpus);
            encode_ok(scored)
        }
        Err(error) => encode_err(format!("invalid score request: {error}")),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PipelineRequest {
    #[serde(default)]
    streams: Vec<Stream>,
    #[serde(default)]
    trust_opts: TrustOptions,
    #[serde(default)]
    score_opts: ScoreOptions,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PipelineResponse {
    picker: RankedPicker,
    rejected: Vec<Rejection>,
}

/// One-shot pipeline: parse + trust + score + rank + pick.
///
/// Request: `{ "streams": Stream[], "trustOpts": TrustOptions, "scoreOpts": ScoreOptions }`
/// Response: `{ "picker": RankedPicker, "rejected": Rejection[] }`
///
/// # Safety
/// `ptr`/`len` must describe a valid input buffer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn swormharbor_run_pipeline(ptr: *const u8, len: usize) -> *mut u8 {
    let input = unsafe { read_input(ptr, len) };
    write_output(run_pipeline_impl(&input))
}

fn run_pipeline_impl(input: &[u8]) -> Vec<u8> {
    match serde_json::from_slice::<PipelineRequest>(input) {
        Ok(request) => {
            let parsed: Vec<ParsedStream> = request
                .streams
                .into_iter()
                .map(parser::parse_stream)
                .collect();
            let trust_result = trust::apply_trust(parsed, &request.trust_opts);
            let corpus = scoring::compute_corpus_stats(&trust_result.keep, &request.score_opts);
            let scored: Vec<ScoredStream> = trust_result
                .keep
                .into_iter()
                .map(|stream| scoring::score_stream(stream, &request.score_opts, &corpus))
                .collect();
            let picker = scoring::rank_and_pick(
                scored,
                &request.score_opts.active_debrids,
                request.score_opts.respect_addon_order,
            );
            encode_ok(PipelineResponse {
                picker,
                rejected: trust_result.rejected,
            })
        }
        Err(error) => encode_err(format!("invalid pipeline request: {error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run_pipeline_json(json: &str) -> serde_json::Value {
        let bytes = run_pipeline_impl(json.as_bytes());
        serde_json::from_slice(&bytes).expect("valid envelope")
    }

    #[test]
    fn pipeline_keeps_a_clean_cached_stream_and_picks_it() {
        let request = serde_json::json!({
            "streams": [
                {
                    "name": "Torrentio",
                    "title": "Movie.2020.1080p.WEB-DL.HEVC.DDP5.1.4.2 GB",
                    "infoHash": "abcdef0123456789abcdef0123456789abcdef01",
                    "addonId": "torrentio",
                    "addonName": "Torrentio"
                }
            ],
            "trustOpts": { "kind": "movie", "expectedTitle": "Movie", "expectedYear": 2020 },
            "scoreOpts": { "activeDebrids": ["tb"] }
        });
        let response = run_pipeline_json(&request.to_string());
        assert_eq!(response["ok"], serde_json::json!(true));
        assert!(response["value"]["picker"]["primary"].is_object());
        assert_eq!(response["value"]["rejected"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn pipeline_rejects_a_suspicious_extension() {
        let request = serde_json::json!({
            "streams": [
                { "name": "x", "infoHash": "abcdef", "addonId": "a", "addonName": "A",
                  "behaviorHints": { "filename": "Setup.exe" } }
            ],
            "trustOpts": { "kind": "movie" },
            "scoreOpts": {}
        });
        let response = run_pipeline_json(&request.to_string());
        assert_eq!(response["ok"], serde_json::json!(true));
        assert_eq!(response["value"]["rejected"].as_array().unwrap().len(), 1);
    }

}
