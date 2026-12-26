use std::{
    collections::VecDeque,
    fmt::Display,
    path::PathBuf,
    process::{ExitStatus, Stdio},
    sync::{Arc, Mutex as StdMutex},
    time::{Duration, Instant},
};

use log::error;
use serde::Serialize;
use specta::Type;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdin, ChildStdout, Command},
};
use vampirc_uci::UciMessage;

use crate::error::Error;

use super::{normalize_uci_moves_for_fen, types::GoMode};

#[cfg(target_os = "windows")]
pub const CREATE_NO_WINDOW: u32 = 0x08000000;

const STDERR_RING_CAPACITY: usize = 25;
const STDERR_SUMMARY_MAX_CHARS: usize = 600;
const HANDSHAKE_TIMEOUT_SECS: u64 = 20;

/// Returns true for noisy Android dynamic linker warnings (e.g. dlopen probes for libOpenCL.so)
/// that flood stderr (~900 chars each) and bury the real failure line.
pub(crate) fn is_linker_noise(line: &str) -> bool {
    let trimmed = line.trim_start();
    trimmed.starts_with("WARNING: linker:") || trimmed.contains("WARNING: linker: library")
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum EngineLog {
    Gui(String),
    Engine(String),
}

pub enum EngineReader {
    Child(Lines<BufReader<ChildStdout>>),
    #[cfg(target_os = "android")]
    Embedded(tokio::sync::mpsc::UnboundedReceiver<std::io::Result<String>>),
}

impl EngineReader {
    pub async fn next_line(&mut self) -> std::io::Result<Option<String>> {
        match self {
            Self::Child(lines) => lines.next_line().await,
            #[cfg(target_os = "android")]
            Self::Embedded(rx) => match rx.recv().await {
                Some(Ok(line)) => Ok(Some(line)),
                Some(Err(err)) => Err(err),
                None => Ok(None),
            },
        }
    }
}

enum EngineBackend {
    Child {
        stdin: ChildStdin,
        child: Child,
    },
    #[cfg(target_os = "android")]
    Embedded {
        session: Arc<super::embedded_lc0::EmbeddedLc0Session>,
    },
}

pub struct BaseEngine {
    backend: EngineBackend,
    pub reader: Option<EngineReader>,
    logs: Arc<StdMutex<Vec<EngineLog>>>,
    stderr_lines: Arc<StdMutex<VecDeque<String>>>,
}

impl BaseEngine {
    pub async fn spawn(path: PathBuf) -> Result<Self, Error> {
        #[cfg(target_os = "android")]
        {
            let is_lc0 = path
                .file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.to_ascii_lowercase().contains("lc0"))
                .unwrap_or(false);

            if is_lc0 {
                let cache_base = crate::ANDROID_APP_DATA_DIR.get().cloned();
                if let Some(ref base) = cache_base {
                    let lc0_dir = base.join("lc0");
                    if let Err(err) = std::fs::create_dir_all(&lc0_dir) {
                        log::warn!("Failed to create {}: {err}", lc0_dir.display());
                    }
                }
                match super::embedded_lc0::EmbeddedLc0Session::new(cache_base.as_deref()) {
                    Ok(session) => {
                        log::info!(
                            "Spawned in-process Lc0 (liblc0_embedded.so) in classloader-namespace (cache_base={:?})",
                            cache_base
                        );
                        let session = Arc::new(session);
                        let logs = Arc::new(StdMutex::new(Vec::new()));
                        let stderr_lines =
                            Arc::new(StdMutex::new(VecDeque::with_capacity(STDERR_RING_CAPACITY)));
                        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();

                        let reader_session = Arc::clone(&session);
                        let stderr_clone = Arc::clone(&stderr_lines);
                        let logs_clone = Arc::clone(&logs);
                        std::thread::Builder::new()
                            .name("lc0-embedded-reader".to_string())
                            .spawn(move || loop {
                                match reader_session.read_line_blocking() {
                                    Ok(Some(line)) => {
                                        if tx.send(Ok(line)).is_err() {
                                            break;
                                        }
                                    }
                                    Ok(None) => {
                                        let err_msg = reader_session.last_error();
                                        if !err_msg.is_empty() {
                                            if let Ok(mut buf) = stderr_clone.lock() {
                                                if buf.len() >= STDERR_RING_CAPACITY {
                                                    buf.pop_front();
                                                }
                                                buf.push_back(err_msg.clone());
                                            }
                                            if let Ok(mut log_vec) = logs_clone.lock() {
                                                log_vec.push(EngineLog::Engine(format!(
                                                    "[stderr] {}",
                                                    err_msg
                                                )));
                                            }
                                        }
                                        break;
                                    }
                                    Err(err) => {
                                        let msg = err.to_string();
                                        if !msg.is_empty() {
                                            error!("Embedded Lc0 error: {}", msg);
                                            if let Ok(mut buf) = stderr_clone.lock() {
                                                if buf.len() >= STDERR_RING_CAPACITY {
                                                    buf.pop_front();
                                                }
                                                buf.push_back(msg.clone());
                                            }
                                            if let Ok(mut log_vec) = logs_clone.lock() {
                                                log_vec.push(EngineLog::Engine(format!(
                                                    "[stderr] {}",
                                                    msg
                                                )));
                                            }
                                        }
                                        let _ = tx.send(Err(err));
                                        break;
                                    }
                                }
                            })
                            .map_err(|e| {
                                Error::Message(format!("Failed to spawn Lc0 reader thread: {e}"))
                            })?;

                        return Ok(Self {
                            backend: EngineBackend::Embedded { session },
                            reader: Some(EngineReader::Embedded(rx)),
                            logs,
                            stderr_lines,
                        });
                    }
                    Err(err) => {
                        log::warn!(
                            "Failed to initialize in-process liblc0_embedded.so ({}); falling back to subprocess {}",
                            err,
                            path.display()
                        );
                    }
                }
            }
        }

        let mut command = Command::new(&path);
        #[cfg(target_os = "android")]
        {
            // Lc0's OpenCL backend stores its SGEMM autotuner cache (leelaz_opencl_tuning) in
            // $XDG_CACHE_HOME/lc0/ when XDG_CACHE_HOME is set, otherwise in $HOME/.cache/lc0/,
            // otherwise relative to the working directory. Point both the working directory and
            // XDG_CACHE_HOME at the persistent app data dir so the tuning survives restarts and
            // overwrite installs: <appDataDir>/lc0/leelaz_opencl_tuning.
            let is_lc0 = path
                .file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.to_ascii_lowercase().contains("lc0"))
                .unwrap_or(false);
            let lc0_dirs = if is_lc0 {
                crate::ANDROID_APP_DATA_DIR.get().map(|base| {
                    let lc0_dir = base.join("lc0");
                    if let Err(err) = std::fs::create_dir_all(&lc0_dir) {
                        log::warn!("Failed to create {}: {err}", lc0_dir.display());
                    }
                    (base.clone(), lc0_dir)
                })
            } else {
                None
            };
            let is_rodent = path
                .file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.to_ascii_lowercase().contains("rodent"))
                .unwrap_or(false);
            let rodent_dirs = if is_rodent {
                crate::ANDROID_APP_DATA_DIR.get().map(|base| {
                    let rodent_dir = base.join("rodent-iv");
                    let pers_dir = rodent_dir.join("personalities");
                    let _ = std::fs::create_dir_all(&pers_dir);
                    (rodent_dir, pers_dir)
                })
            } else {
                None
            };
            if let Some((base, lc0_dir)) = lc0_dirs {
                command.current_dir(&lc0_dir);
                command.env("XDG_CACHE_HOME", &base);
            } else if let Some((rodent_dir, pers_dir)) = rodent_dirs {
                command.current_dir(&rodent_dir);
                command.env("RODENT4PERSONALITIES", &pers_dir);
            } else {
                command.current_dir(std::env::temp_dir());
            }
        }
        #[cfg(not(target_os = "android"))]
        command.current_dir(path.parent().unwrap_or(&path));
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(target_os = "windows")]
        command.creation_flags(CREATE_NO_WINDOW);

        let mut child = command.spawn()?;

        let stdin = child.stdin.take().ok_or(Error::NoStdin)?;
        let stdout = child.stdout.take().ok_or(Error::NoStdout)?;
        let reader = EngineReader::Child(BufReader::new(stdout).lines());

        let logs = Arc::new(StdMutex::new(Vec::new()));
        let stderr_lines = Arc::new(StdMutex::new(VecDeque::with_capacity(STDERR_RING_CAPACITY)));

        if let Some(stderr) = child.stderr.take() {
            let logs_clone = Arc::clone(&logs);
            let stderr_clone = Arc::clone(&stderr_lines);
            tokio::spawn(async move {
                let mut stderr_reader = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = stderr_reader.next_line().await {
                    if !is_linker_noise(&line) {
                        error!("Engine stderr: {}", line);
                        if let Ok(mut buf) = stderr_clone.lock() {
                            if buf.len() >= STDERR_RING_CAPACITY {
                                buf.pop_front();
                            }
                            buf.push_back(line.clone());
                        }
                    }
                    if let Ok(mut log_vec) = logs_clone.lock() {
                        log_vec.push(EngineLog::Engine(format!("[stderr] {}", line)));
                    }
                }
            });
        }

        Ok(Self {
            backend: EngineBackend::Child { stdin, child },
            reader: Some(reader),
            logs,
            stderr_lines,
        })
    }

    pub fn take_reader(&mut self) -> Option<EngineReader> {
        self.reader.take()
    }

    pub fn reader_mut(&mut self) -> Option<&mut EngineReader> {
        self.reader.as_mut()
    }

    pub fn get_logs(&self) -> Vec<EngineLog> {
        self.logs
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    pub fn recent_stderr(&self) -> Vec<String> {
        let mut out = self
            .stderr_lines
            .lock()
            .map(|guard| guard.iter().cloned().collect::<Vec<_>>())
            .unwrap_or_default();
        #[cfg(target_os = "android")]
        if let EngineBackend::Embedded { ref session } = self.backend {
            let err = session.last_error();
            if !err.is_empty() && !out.iter().any(|l| l == &err) {
                out.push(err);
            }
        }
        out
    }

    pub fn clear_stderr(&self) {
        if let Ok(mut buf) = self.stderr_lines.lock() {
            buf.clear();
        }
    }

    pub fn recent_stderr_summary(&self, max_lines: usize) -> String {
        let lines = self.recent_stderr();
        let non_empty: Vec<&str> = lines
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty() && !is_linker_noise(s))
            .collect();
        if non_empty.is_empty() {
            return String::new();
        }
        let start = non_empty.len().saturating_sub(max_lines);
        let joined = non_empty[start..].join("\n");
        if joined.chars().count() > STDERR_SUMMARY_MAX_CHARS {
            let truncated: String = joined.chars().take(STDERR_SUMMARY_MAX_CHARS).collect();
            format!("{}...", truncated)
        } else {
            joined
        }
    }

    pub async fn wait_exit_status(&mut self, timeout_ms: u64) -> Option<ExitStatus> {
        match &mut self.backend {
            EngineBackend::Child { child, .. } => {
                if let Ok(Some(status)) = child.try_wait() {
                    // Give stderr reader a brief moment to flush remaining buffered lines.
                    tokio::time::sleep(Duration::from_millis(40)).await;
                    return Some(status);
                }
                match tokio::time::timeout(Duration::from_millis(timeout_ms), child.wait()).await {
                    Ok(Ok(status)) => {
                        tokio::time::sleep(Duration::from_millis(40)).await;
                        Some(status)
                    }
                    _ => None,
                }
            }
            #[cfg(target_os = "android")]
            EngineBackend::Embedded { .. } => None,
        }
    }

    pub fn format_exit_status(status: Option<ExitStatus>) -> String {
        match status {
            Some(s) => {
                #[cfg(unix)]
                {
                    use std::os::unix::process::ExitStatusExt;
                    if let Some(sig) = s.signal() {
                        return format!("killed by signal {}", sig);
                    }
                }
                match s.code() {
                    Some(code) => format!("exit code {}", code),
                    None => s.to_string(),
                }
            }
            None => "process exited (status unavailable)".to_string(),
        }
    }

    fn log_gui(&mut self, cmd: &str) {
        if let Ok(mut guard) = self.logs.lock() {
            guard.push(EngineLog::Gui(format!("{}\n", cmd)));
        }
    }

    pub fn log_engine(&mut self, line: &str) {
        if let Ok(mut guard) = self.logs.lock() {
            guard.push(EngineLog::Engine(line.to_string()));
        }
    }

    pub async fn init_uci(&mut self) -> Result<(), Error> {
        self.send("uci").await?;
        self.wait_for("uciok").await?;
        self.send("isready").await?;
        self.wait_for("readyok").await?;
        self.clear_stderr();
        Ok(())
    }

    pub async fn send(&mut self, cmd: &str) -> Result<(), Error> {
        self.log_gui(cmd);
        match &mut self.backend {
            EngineBackend::Child { stdin, .. } => {
                let msg = format!("{}\n", cmd);
                stdin.write_all(msg.as_bytes()).await?;
                Ok(())
            }
            #[cfg(target_os = "android")]
            EngineBackend::Embedded { session } => {
                session.send_line(cmd)?;
                Ok(())
            }
        }
    }

    pub async fn wait_for(&mut self, expected: &str) -> Result<(), Error> {
        self.wait_for_timeout(expected, Duration::from_secs(HANDSHAKE_TIMEOUT_SECS))
            .await
    }

    pub async fn wait_for_timeout(
        &mut self,
        expected: &str,
        timeout: Duration,
    ) -> Result<(), Error> {
        let deadline = Instant::now() + timeout;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                let stderr = self.recent_stderr_summary(8);
                let suffix = if stderr.is_empty() {
                    String::new()
                } else {
                    format!("\nstderr:\n{}", stderr)
                };
                return Err(Error::Message(format!(
                    "Engine timed out waiting for '{}' after {}s{}",
                    expected,
                    timeout.as_secs(),
                    suffix
                )));
            }
            let next = {
                let reader = self.reader.as_mut().ok_or(Error::EngineDisconnected)?;
                tokio::time::timeout(remaining, reader.next_line()).await
            };
            let line = match next {
                Ok(Ok(line)) => line,
                Ok(Err(err)) => {
                    let status = self.wait_exit_status(200).await;
                    let stderr = self.recent_stderr_summary(8);
                    let suffix = if stderr.is_empty() {
                        String::new()
                    } else {
                        format!("\nstderr:\n{}", stderr)
                    };
                    return Err(Error::Message(format!(
                        "Engine I/O error waiting for '{}': {} ({}){}",
                        expected,
                        err,
                        Self::format_exit_status(status),
                        suffix
                    )));
                }
                Err(_) => {
                    let stderr = self.recent_stderr_summary(8);
                    let suffix = if stderr.is_empty() {
                        String::new()
                    } else {
                        format!("\nstderr:\n{}", stderr)
                    };
                    return Err(Error::Message(format!(
                        "Engine timed out waiting for '{}' after {}s{}",
                        expected,
                        timeout.as_secs(),
                        suffix
                    )));
                }
            };
            let Some(line) = line else {
                let status = self.wait_exit_status(300).await;
                let stderr = self.recent_stderr_summary(8);
                let suffix = if stderr.is_empty() {
                    String::new()
                } else {
                    format!("\nstderr:\n{}", stderr)
                };
                return Err(Error::Message(format!(
                    "Engine exited before '{}' ({}){}",
                    expected,
                    Self::format_exit_status(status),
                    suffix
                )));
            };
            self.log_engine(&line);
            if line.starts_with(expected) {
                return Ok(());
            }
        }
    }

    pub async fn set_option<T>(&mut self, name: &str, value: T) -> Result<(), Error>
    where
        T: Display,
    {
        let cmd = format!("setoption name {} value {}", name, value);
        self.send(&cmd).await
    }

    pub async fn set_position(&mut self, fen: &str, moves: &[String]) -> Result<(), Error> {
        let normalized_moves = normalize_uci_moves_for_fen(fen, moves)?;
        let cmd = if moves.is_empty() {
            format!("position fen {}", fen)
        } else {
            format!("position fen {} moves {}", fen, normalized_moves.join(" "))
        };
        self.send(&cmd).await
    }

    pub async fn go(&mut self, mode: &GoMode) -> Result<(), Error> {
        let cmd = mode.to_uci_string();
        self.send(&cmd).await
    }

    pub async fn stop(&mut self) -> Result<(), Error> {
        self.send("stop").await
    }

    pub async fn quit(&mut self) -> Result<(), Error> {
        self.send("quit").await
    }

    pub async fn wait_for_bestmove(&mut self) -> Result<String, Error> {
        loop {
            let line = {
                let reader = self.reader.as_mut().ok_or(Error::EngineDisconnected)?;
                reader.next_line().await?
            };
            let Some(line) = line else {
                let status = self.wait_exit_status(300).await;
                let stderr = self.recent_stderr_summary(8);
                let suffix = if stderr.is_empty() {
                    String::new()
                } else {
                    format!("\nstderr:\n{}", stderr)
                };
                return Err(Error::Message(format!(
                    "Engine exited before bestmove ({}){}",
                    Self::format_exit_status(status),
                    suffix
                )));
            };
            self.log_engine(&line);
            if let UciMessage::BestMove { best_move, .. } = vampirc_uci::parse_one(&line) {
                return Ok(best_move.to_string());
            }
        }
    }

    pub fn kill_sync(&mut self) {
        match &mut self.backend {
            EngineBackend::Child { child, .. } => {
                let _ = child.start_kill();
            }
            #[cfg(target_os = "android")]
            EngineBackend::Embedded { session } => {
                session.stop();
            }
        }
    }
}

impl Drop for BaseEngine {
    fn drop(&mut self) {
        self.kill_sync();
    }
}

#[cfg(test)]
mod tests {
    use super::is_linker_noise;

    #[test]
    fn filters_android_linker_warnings_only() {
        assert!(is_linker_noise(
            r#"WARNING: linker: library "/system/vendor/lib64/libOpenCL.so" needed or dlopened by "liblc0.so" is not accessible"#
        ));
        assert!(!is_linker_noise("error: OpenCL error: CL_PLATFORM_NOT_FOUND_KHR"));
        assert!(!is_linker_noise("Loading weights file from: /data/..."));
    }
}
