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


// ==================== Spectator Hub: Followed Players & Tournaments ====================

fn build_lichess_client(read_timeout_secs: u64) -> Result<reqwest::Client, String> {
    let roots = webpki_root_certs::TLS_SERVER_ROOT_CERTS
        .iter()
        .map(|der| reqwest::Certificate::from_der(der.as_ref()))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("tls roots: {e}"))?;
    reqwest::Client::builder()
        .tls_certs_only(roots)
        .user_agent("EnCroissant/0.16.2 (https://github.com/PaperScrip/EnCroissant-Go)")
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(read_timeout_secs))
        .http1_only()
        .pool_max_idle_per_host(0)
        .build()
        .map_err(|e| format!("client: {e}"))
}

#[derive(Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LichessUserBasic {
    pub id: String,
    pub username: String,
    pub title: Option<String>,
}

#[tauri::command]
#[specta::specta]
pub async fn lichess_lookup_user(username: String) -> Result<LichessUserBasic, Error> {
    let clean = username.trim();
    if clean.is_empty()
        || clean.len() > 40
        || !clean.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(Error::Message("无效的 Lichess 用户名".into()));
    }
    let client = build_lichess_client(20).map_err(Error::Message)?;
    let url = format!("https://lichess.org/api/user/{clean}");
    let resp = client
        .get(&url)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| Error::Message(format!("网络请求失败: {e}")))?;
    if resp.status().as_u16() == 404 {
        return Err(Error::Message(format!("未找到 Lichess 棋手：{clean}")));
    }
    if !resp.status().is_success() {
        return Err(Error::Message(format!("Lichess 返回 HTTP {}", resp.status().as_u16())));
    }
    let val: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| Error::Message(format!("解析棋手信息失败: {e}")))?;
    if val.get("disabled").and_then(|v| v.as_bool()).unwrap_or(false) {
        return Err(Error::Message(format!("棋手账号已注销：{clean}")));
    }
    let id = val
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or(&clean.to_ascii_lowercase())
        .to_string();
    let uname = val
        .get("username")
        .and_then(|v| v.as_str())
        .unwrap_or(clean)
        .to_string();
    let title = val
        .get("title")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    Ok(LichessUserBasic {
        id,
        username: uname,
        title,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn lichess_users_status(ids: Vec<String>) -> Result<serde_json::Value, Error> {
    if ids.is_empty() {
        return Ok(serde_json::Value::Array(vec![]));
    }
    let client = build_lichess_client(20).map_err(Error::Message)?;
    let mut all = Vec::new();
    for chunk in ids.chunks(100) {
        let joined = chunk
            .iter()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(",");
        if joined.is_empty() {
            continue;
        }
        let url = format!(
            "https://lichess.org/api/users/status?ids={joined}&withGameIds=true&withGameMetas=true"
        );
        let resp = client
            .get(&url)
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|e| Error::Message(format!("查询棋手状态失败: {e}")))?;
        if !resp.status().is_success() {
            return Err(Error::Message(format!(
                "Lichess 状态接口返回 HTTP {}",
                resp.status().as_u16()
            )));
        }
        let val: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| Error::Message(format!("解析棋手状态失败: {e}")))?;
        if let Some(arr) = val.as_array() {
            all.extend(arr.iter().cloned());
        }
    }
    Ok(serde_json::Value::Array(all))
}

#[tauri::command]
#[specta::specta]
pub async fn lichess_broadcasts_top() -> Result<serde_json::Value, Error> {
    let client = build_lichess_client(20).map_err(Error::Message)?;
    let resp = client
        .get("https://lichess.org/api/broadcast/top")
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| Error::Message(format!("获取转播列表失败: {e}")))?;
    if !resp.status().is_success() {
        return Err(Error::Message(format!(
            "Lichess 转播接口返回 HTTP {}",
            resp.status().as_u16()
        )));
    }
    resp.json()
        .await
        .map_err(|e| Error::Message(format!("解析转播列表失败: {e}")))
}

#[tauri::command]
#[specta::specta]
pub async fn lichess_broadcast_round(round_id: String) -> Result<serde_json::Value, Error> {
    let clean = round_id.trim();
    if clean.is_empty() || !clean.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(Error::Message("无效的转播轮次 ID".into()));
    }
    let client = build_lichess_client(20).map_err(Error::Message)?;
    let url = format!("https://lichess.org/api/broadcast/-/-/{clean}");
    let resp = client
        .get(&url)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| Error::Message(format!("获取轮次对局失败: {e}")))?;
    if !resp.status().is_success() {
        return Err(Error::Message(format!(
            "Lichess 轮次接口返回 HTTP {}",
            resp.status().as_u16()
        )));
    }
    resp.json()
        .await
        .map_err(|e| Error::Message(format!("解析轮次对局失败: {e}")))
}

#[tauri::command]
#[specta::specta]
pub async fn lichess_broadcast_stream(
    session: String,
    round_id: String,
    on_event: Channel<LichessWatchEvent>,
) -> Result<(), Error> {
    let clean = round_id.trim().to_string();
    if clean.is_empty() || !clean.chars().all(|c| c.is_ascii_alphanumeric()) {
        let _ = on_event.send(LichessWatchEvent::Error {
            message: "invalid broadcast round id".into(),
        });
        return Ok(());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    WATCH_CANCEL_FLAGS.insert(session.clone(), cancel.clone());
    let result = run_broadcast_stream(&clean, &cancel, &on_event).await;
    WATCH_CANCEL_FLAGS.remove(&session);
    if let Err(message) = result {
        let _ = on_event.send(LichessWatchEvent::Error { message });
    }
    Ok(())
}

async fn run_broadcast_stream(
    round_id: &str,
    cancel: &AtomicBool,
    on_event: &Channel<LichessWatchEvent>,
) -> Result<(), String> {
    let client = build_lichess_client(90)?;
    let url = format!("https://lichess.org/api/stream/broadcast/round/{round_id}.pgn");
    let response = tokio::select! {
        res = client.get(&url).header("Accept", "application/x-chess-pgn").send() => res.map_err(|e| format!("network: {e}"))?,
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
                    let text = String::from_utf8_lossy(&line).trim_end_matches(&['\r', '\n'][..]).to_string();
                    let _ = on_event.send(LichessWatchEvent::Line { line: text });
                }
            }
            Some(Err(e)) => return Err(format!("network: {e}")),
            None => break,
        }
    }
    if !buffer.is_empty() {
        let rest = String::from_utf8_lossy(&buffer).trim_end_matches(&['\r', '\n'][..]).to_string();
        let _ = on_event.send(LichessWatchEvent::Line { line: rest });
    }
    let _ = on_event.send(LichessWatchEvent::End);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn lichess_arenas_current() -> Result<serde_json::Value, Error> {
    let client = build_lichess_client(20).map_err(Error::Message)?;
    let resp = client
        .get("https://lichess.org/api/tournament")
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| Error::Message(format!("获取 Arena 锦标赛失败: {e}")))?;
    if !resp.status().is_success() {
        return Err(Error::Message(format!(
            "Lichess Arena 接口返回 HTTP {}",
            resp.status().as_u16()
        )));
    }
    resp.json()
        .await
        .map_err(|e| Error::Message(format!("解析 Arena 锦标赛失败: {e}")))
}

#[tauri::command]
#[specta::specta]
pub async fn lichess_arena_detail(tournament_id: String) -> Result<serde_json::Value, Error> {
    let clean = tournament_id.trim();
    if clean.is_empty() || !clean.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(Error::Message("无效的 Arena ID".into()));
    }
    let client = build_lichess_client(20).map_err(Error::Message)?;
    let url = format!("https://lichess.org/api/tournament/{clean}");
    let resp = client
        .get(&url)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| Error::Message(format!("获取 Arena 详情失败: {e}")))?;
    if !resp.status().is_success() {
        return Err(Error::Message(format!(
            "Lichess Arena 详情接口返回 HTTP {}",
            resp.status().as_u16()
        )));
    }
    resp.json()
        .await
        .map_err(|e| Error::Message(format!("解析 Arena 详情失败: {e}")))
}

#[tauri::command]
#[specta::specta]
pub async fn lichess_game_summary(game_id: String) -> Result<serde_json::Value, Error> {
    let clean = game_id.trim();
    if clean.len() < 8 || !clean.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(Error::Message("无效的 Lichess 对局 ID".into()));
    }
    let id8 = &clean[..8];
    let client = build_lichess_client(15).map_err(Error::Message)?;
    let url = format!(
        "https://lichess.org/game/export/{id8}?moves=false&tags=true&clocks=false&evals=false&opening=false"
    );
    let resp = client
        .get(&url)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| Error::Message(format!("获取 Lichess 对局摘要失败: {e}")))?;
    if !resp.status().is_success() {
        return Err(Error::Message(format!(
            "Lichess 对局摘要返回 HTTP {}",
            resp.status().as_u16()
        )));
    }
    resp.json()
        .await
        .map_err(|e| Error::Message(format!("解析 Lichess 对局摘要失败: {e}")))
}
