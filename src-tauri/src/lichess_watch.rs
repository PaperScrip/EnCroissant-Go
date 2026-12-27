use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::Duration;

use dashmap::DashMap;
use futures_util::StreamExt;
use once_cell::sync::Lazy;
use serde::Serialize;
use specta::Type;
use tauri::ipc::Channel;

use crate::{error::Error, AppState};

/// Events pushed to the frontend while watching a Lichess game stream.
#[derive(Clone, Serialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LichessWatchEvent {
    /// The HTTP response arrived; status is the HTTP status code.
    Open { status: u16 },
    /// One NDJSON line from the stream.
    Line { line: String },
    /// The stream ended normally (game finished or server closed it).
    End,
    /// The connection failed or broke mid-stream.
    Error { message: String },
    /// The watcher was stopped from the frontend.
    Stopped,
}

static WATCH_CANCEL_FLAGS: Lazy<DashMap<String, Arc<AtomicBool>>> = Lazy::new(DashMap::new);

fn valid_game_id(id: &str) -> bool {
    (id.len() == 8 || id.len() == 12) && id.chars().all(|c| c.is_ascii_alphanumeric())
}

/// Streams https://lichess.org/api/stream/game/{game_id} (NDJSON) and forwards every
/// line through the channel. Resolves when the stream ends, fails or is stopped.
/// Uses bundled Mozilla roots (no Android platform verifier) and no overall timeout,
/// since a watched game can last hours.
#[tauri::command]
#[specta::specta]
pub async fn lichess_watch_stream(
    session: String,
    game_id: String,
    on_event: Channel<LichessWatchEvent>,
) -> Result<(), Error> {
    if !valid_game_id(&game_id) {
        let _ = on_event.send(LichessWatchEvent::Error {
            message: "invalid game id".into(),
        });
        return Ok(());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    WATCH_CANCEL_FLAGS.insert(session.clone(), cancel.clone());

    let result = run_stream(&game_id, &cancel, &on_event).await;
    WATCH_CANCEL_FLAGS.remove(&session);
    if let Err(message) = result {
        let _ = on_event.send(LichessWatchEvent::Error { message });
    }
    Ok(())
}

async fn run_stream(
    game_id: &str,
    cancel: &AtomicBool,
    on_event: &Channel<LichessWatchEvent>,
) -> Result<(), String> {
    let roots = webpki_root_certs::TLS_SERVER_ROOT_CERTS
        .iter()
        .map(|der| reqwest::Certificate::from_der(der.as_ref()))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("tls roots: {e}"))?;
    let client = reqwest::Client::builder()
        .tls_certs_only(roots)
        .user_agent("EnCroissant/0.16.2 (https://github.com/franciscoBSalgueiro/en-croissant)")
        .connect_timeout(Duration::from_secs(15))
        // Lichess sends keep-alive newlines every few seconds; a long silence means a dead link.
        .read_timeout(Duration::from_secs(45))
        .http1_only()
        .pool_max_idle_per_host(0)
        .build()
        .map_err(|e| format!("client: {e}"))?;

    let url = format!("https://lichess.org/api/stream/game/{game_id}");
    let response = tokio::select! {
        res = client.get(&url).header("Accept", "application/x-ndjson").send() => res.map_err(|e| format!("network: {e}"))?,
        _ = wait_cancel(cancel) => {
            let _ = on_event.send(LichessWatchEvent::Stopped);
            return Ok(());
        }
    };
    let status = response.status().as_u16();
    let _ = on_event.send(LichessWatchEvent::Open { status });
    if !response.status().is_success() {
        return Ok(());
    }

    let mut stream = response.bytes_stream();
    let mut buffer: Vec<u8> = Vec::new();
    loop {
        let next = tokio::select! {
            chunk = stream.next() => chunk,
            _ = wait_cancel(cancel) => {
                let _ = on_event.send(LichessWatchEvent::Stopped);
                return Ok(());
            }
        };
        match next {
            Some(Ok(bytes)) => {
                buffer.extend_from_slice(&bytes);
                while let Some(pos) = buffer.iter().position(|b| *b == b'\n') {
                    let line: Vec<u8> = buffer.drain(..=pos).collect();
                    let text = String::from_utf8_lossy(&line).trim().to_string();
                    if !text.is_empty() {
                        let _ = on_event.send(LichessWatchEvent::Line { line: text });
                    }
                }
            }
            Some(Err(e)) => return Err(format!("network: {e}")),
            None => break,
        }
    }
    let rest = String::from_utf8_lossy(&buffer).trim().to_string();
    if !rest.is_empty() {
        let _ = on_event.send(LichessWatchEvent::Line { line: rest });
    }
    let _ = on_event.send(LichessWatchEvent::End);
    Ok(())
}

async fn wait_cancel(cancel: &AtomicBool) {
    while !cancel.load(Ordering::Relaxed) {
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
}

#[tauri::command]
#[specta::specta]
pub fn lichess_watch_stop(session: String) {
    if let Some(flag) = WATCH_CANCEL_FLAGS.get(&session) {
        flag.store(true, Ordering::Relaxed);
    }
}

/// Returns true when the local database already contains a game with this Site header.
#[tauri::command]
#[specta::specta]
pub async fn local_db_has_site(
    db_path: std::path::PathBuf,
    site: String,
    state: tauri::State<'_, AppState>,
) -> Result<bool, Error> {
    if !db_path.exists() {
        return Ok(false);
    }
    crate::db::database_has_site(&state, &db_path, &site)
}
