use std::{
    fmt::Display,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Instant,
};

use derivative::Derivative;
use governor::{Quota, RateLimiter};
use log::{info, warn};
use nonzero_ext::*;
use serde::{Deserialize, Serialize};
use shakmaty::{
    fen::Fen, san::SanPlus, uci::UciMove, ByColor, CastlingMode, Chess, Color, EnPassantMode,
    Position, Role,
};
use specta::Type;
use tauri::Manager;
use tauri_specta::Event;
use tokio::sync::Mutex;
use vampirc_uci::{
    parse_one,
    uci::{Score, ScoreValue},
    UciInfoAttribute, UciMessage, UciOptionConfig,
};

use crate::{
    db::{is_position_in_db, GameQuery, PositionQueryJs},
    engine::{
        parse_fen_and_apply_moves, BaseEngine, EngineLog, EngineOption, EngineReader, GoMode,
    },
    error::Error,
    progress::update_progress,
    AppState,
};

pub struct EngineProcess {
    base: BaseEngine,
    last_depth: u32,
    best_moves: Vec<BestMoves>,
    last_best_moves: Vec<BestMoves>,
    last_progress: f32,
    options: EngineOptions,
    go_mode: GoMode,
    running: bool,
    real_multipv: u16,
    start: Instant,
    killed_by_user: bool,
}

impl EngineProcess {
    async fn new(path: PathBuf) -> Result<(Self, EngineReader), Error> {
        let mut base = BaseEngine::spawn(path).await?;
        base.init_uci().await?;
        let reader = base.take_reader().ok_or(Error::EngineDisconnected)?;

        Ok((
            Self {
                base,
                last_depth: 0,
                best_moves: Vec::new(),
                last_best_moves: Vec::new(),
                last_progress: 0.0,
                options: EngineOptions::default(),
                real_multipv: 0,
                go_mode: GoMode::Infinite,
                running: false,
                start: Instant::now(),
                killed_by_user: false,
            },
            reader,
        ))
    }

    async fn set_option<T>(&mut self, name: &str, value: T) -> Result<(), Error>
    where
        T: Display,
    {
        self.base.set_option(name, value).await
    }

    async fn set_options(&mut self, options: EngineOptions) -> Result<(), Error> {
        let fen_changed = options.fen != self.options.fen;
        let fen: Fen = options.fen.parse()?;
        let setup = fen.as_setup();
        let castling_mode = CastlingMode::detect(setup);
        let pos = parse_fen_and_apply_moves(&options.fen, &options.moves)?;

        if fen_changed {
            if castling_mode.is_chess960() {
                self.set_option("UCI_Chess960", "true").await?;
            } else {
                self.set_option("UCI_Chess960", "false").await?;
            }
        }

        let multipv = options
            .extra_options
            .iter()
            .find(|x| x.name == "MultiPV")
            .map(|x| x.value.parse().unwrap_or(1))
            .unwrap_or(1);

        self.real_multipv = multipv.min(pos.legal_moves().len() as u16);

        for option in &options.extra_options {
            if !self.options.extra_options.contains(option) && option.name != "UCI_Chess960" {
                self.set_option(&option.name, &option.value).await?;
            }
        }

        if fen_changed || options.moves != self.options.moves {
            self.set_position(&options.fen, &options.moves).await?;
        }
        self.last_depth = 0;
        self.options = options.clone();
        self.best_moves.clear();
        self.last_best_moves.clear();
        self.last_progress = 0.0;
        Ok(())
    }

    async fn set_position(&mut self, fen: &str, moves: &[String]) -> Result<(), Error> {
        self.base.set_position(fen, moves).await?;
        self.options.fen = fen.to_string();
        self.options.moves = moves.to_owned();
        Ok(())
    }

    async fn go(&mut self, mode: &GoMode) -> Result<(), Error> {
        self.go_mode = mode.clone();
        self.base.go(mode).await?;
        self.running = true;
        self.start = Instant::now();
        Ok(())
    }

    async fn stop(&mut self) -> Result<(), Error> {
        self.base.stop().await?;
        self.running = false;
        Ok(())
    }

    async fn kill(&mut self) -> Result<(), Error> {
        self.killed_by_user = true;
        let _ = self.base.quit().await;
        self.running = false;
        Ok(())
    }

    pub fn kill_sync(&mut self) {
        self.killed_by_user = true;
        self.base.kill_sync();
    }
}

#[derive(Clone, Serialize, Debug, Derivative, Type)]
#[derivative(Default)]
pub struct BestMoves {
    // u64 because a long search passes u32::MAX nodes. The TypeScript type
    // stays `number`, which holds the count exactly up to 2^53.
    #[specta(type = f64)]
    nodes: u64,
    depth: u32,
    score: Score,
    #[serde(rename = "uciMoves")]
    uci_moves: Vec<String>,
    #[serde(rename = "sanMoves")]
    san_moves: Vec<String>,
    #[derivative(Default(value = "1"))]
    multipv: u16,
    nps: u32,
}

#[derive(Serialize, Debug, Clone, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct BestMovesPayload {
    pub best_lines: Vec<BestMoves>,
    pub engine: String,
    pub tab: String,
    pub fen: String,
    pub moves: Vec<String>,
    pub progress: f64,
}

fn invert_score(score: Score) -> Score {
    let new_value = match score.value {
        ScoreValue::Cp(x) => ScoreValue::Cp(-x),
        ScoreValue::Mate(x) => ScoreValue::Mate(-x),
    };
    let new_wdl = score.wdl.map(|(w, d, l)| (l, d, w));
    Score {
        value: new_value,
        wdl: new_wdl,
        ..score
    }
}

fn parse_uci_attrs(
    attrs: Vec<UciInfoAttribute>,
    fen: &Fen,
    moves: &[String],
) -> Result<BestMoves, Error> {
    let mut best_moves = BestMoves::default();

    let mut pos = parse_fen_and_apply_moves(&fen.to_string(), moves)?;
    let turn = pos.turn();

    for a in attrs {
        match a {
            UciInfoAttribute::Pv(m) => {
                for mv in m {
                    let uci: UciMove = mv.to_string().parse()?;
                    let m = uci.to_move(&pos)?;
                    let san = SanPlus::from_move_and_play_unchecked(&mut pos, m);
                    best_moves.san_moves.push(san.to_string());
                    best_moves.uci_moves.push(uci.to_string());
                }
            }
            UciInfoAttribute::Nps(nps) => {
                best_moves.nps = nps as u32;
            }
            UciInfoAttribute::Nodes(nodes) => {
                best_moves.nodes = nodes;
            }
            UciInfoAttribute::Depth(depth) => {
                best_moves.depth = depth;
            }
            UciInfoAttribute::MultiPv(multipv) => {
                best_moves.multipv = multipv;
            }
            UciInfoAttribute::Score(score) => {
                best_moves.score = score;
            }
            _ => (),
        }
    }

    if best_moves.san_moves.is_empty() {
        return Err(Error::NoMovesFound);
    }

    if turn == Color::Black {
        best_moves.score = invert_score(best_moves.score);
    }

    Ok(best_moves)
}

#[derive(Deserialize, Debug, Clone, Type, Derivative, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
#[derivative(Default)]
pub struct EngineOptions {
    pub fen: String,
    pub moves: Vec<String>,
    pub extra_options: Vec<EngineOption>,
}

#[tauri::command]
#[specta::specta]
pub async fn kill_engines(tab: String, state: tauri::State<'_, AppState>) -> Result<(), Error> {
    let keys: Vec<_> = state
        .engine_processes
        .iter()
        .map(|x| x.key().clone())
        .collect();
    for key in keys.clone() {
        if key.0.starts_with(&tab) {
            {
                let process = state.engine_processes.get_mut(&key).unwrap();
                let mut process = process.lock().await;
                process.kill().await?;
            }
            state.engine_processes.remove(&key);
        }
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn kill_engine(
    engine: String,
    tab: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    let key = (tab, engine);
    if let Some(process) = state.engine_processes.get(&key) {
        let mut process = process.lock().await;
        process.kill().await?;
    }
    Ok(())
}
#[tauri::command]
#[specta::specta]
pub async fn stop_engine(
    engine: String,
    tab: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    let key = (tab, engine);
    if let Some(process) = state.engine_processes.get(&key) {
        let mut process = process.lock().await;
        process.stop().await?;
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn get_engine_logs(
    engine: String,
    tab: String,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<EngineLog>, Error> {
    let key = (tab, engine);
    if let Some(process) = state.engine_processes.get(&key) {
        let process = process.lock().await;
        Ok(process.base.get_logs())
    } else {
        Ok(Vec::new())
    }
}

const LC0_BUNDLED_WEIGHTS_NAME: &str = "128x10.T17.6-swa-20000.pb.gz";
const LC0_FIRST_OUTPUT_TIMEOUT_SECS: u64 = 25;

/// Remembers across the app session when Lc0's OpenCL backend has failed on this device
/// (e.g. Android linker namespace blocking libOpenCL.so), so subsequent moves, engine reuses,
/// new tabs, and game analysis stay on Backend=eigen instead of re-sending Backend=opencl
/// and crashing the running Lc0 process.
static LC0_OPENCL_FAILED: AtomicBool = AtomicBool::new(false);

pub(crate) fn is_lc0_path(path: &std::path::Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.to_ascii_lowercase().contains("lc0"))
        .unwrap_or(false)
}

pub(crate) fn is_lc0_opencl_failed() -> bool {
    LC0_OPENCL_FAILED.load(Ordering::Relaxed)
}

fn mark_lc0_opencl_failed() {
    LC0_OPENCL_FAILED.store(true, Ordering::Relaxed);
}

fn is_lc0_forced_eigen(options: &EngineOptions) -> bool {
    options
        .extra_options
        .iter()
        .find(|o| o.name.eq_ignore_ascii_case("Backend"))
        .map(|o| o.value.trim().eq_ignore_ascii_case("eigen"))
        .unwrap_or(false)
}

fn force_lc0_eigen_backend(options: &mut EngineOptions) {
    if let Some(opt) = options
        .extra_options
        .iter_mut()
        .find(|o| o.name.eq_ignore_ascii_case("Backend"))
    {
        opt.value = "eigen".to_string();
    } else {
        options.extra_options.push(EngineOption {
            name: "Backend".to_string(),
            value: "eigen".to_string(),
        });
    }
}

/// Rewrites Backend=opencl (or unset Backend) to Backend=eigen when OpenCL is known to be
/// unavailable, while preserving any other explicitly chosen backend (e.g. blas/random).
fn apply_lc0_opencl_fallback_if_needed(extra_options: &mut Vec<EngineOption>, opencl_failed: bool) {
    if !opencl_failed {
        return;
    }
    if let Some(opt) = extra_options
        .iter_mut()
        .find(|o| o.name.eq_ignore_ascii_case("Backend"))
    {
        let val = opt.value.trim();
        if val.is_empty() || val.eq_ignore_ascii_case("opencl") {
            opt.value = "eigen".to_string();
        }
    } else {
        extra_options.push(EngineOption {
            name: "Backend".to_string(),
            value: "eigen".to_string(),
        });
    }
}

fn prepare_lc0_options(
    path: &std::path::Path,
    app: &tauri::AppHandle,
    options: &mut EngineOptions,
) -> Result<(), Error> {
    if !is_lc0_path(path) {
        return Ok(());
    }

    apply_lc0_opencl_fallback_if_needed(&mut options.extra_options, is_lc0_opencl_failed());

    let current_weights = options
        .extra_options
        .iter()
        .find(|o| o.name.eq_ignore_ascii_case("WeightsFile"))
        .map(|o| o.value.trim().to_string())
        .unwrap_or_default();

    if !current_weights.is_empty() && std::path::Path::new(&current_weights).is_file() {
        return Ok(());
    }

    let app_data_dir = app.path().app_data_dir().ok().or_else(|| {
        #[cfg(target_os = "android")]
        {
            crate::ANDROID_APP_DATA_DIR.get().cloned()
        }
        #[cfg(not(target_os = "android"))]
        {
            None
        }
    });

    let candidate = app_data_dir.map(|dir| {
        dir.join("engines")
            .join("weights")
            .join(LC0_BUNDLED_WEIGHTS_NAME)
    });

    if let Some(ref cand) = candidate {
        if cand.is_file() {
            let cand_str = cand.to_string_lossy().to_string();
            info!("Auto-substituted Lc0 WeightsFile: {}", cand_str);
            if let Some(opt) = options
                .extra_options
                .iter_mut()
                .find(|o| o.name.eq_ignore_ascii_case("WeightsFile"))
            {
                opt.value = cand_str;
            } else {
                options.extra_options.push(EngineOption {
                    name: "WeightsFile".to_string(),
                    value: cand_str,
                });
            }
            return Ok(());
        }
    }

    let configured_desc = if current_weights.is_empty() {
        "<unset>".to_string()
    } else {
        current_weights
    };
    let candidate_desc = candidate
        .map(|p| p.display().to_string())
        .unwrap_or_else(|| "<unknown appDataDir>".to_string());
    Err(Error::Message(format!(
        "Lc0 weights file not found: {} (checked {})",
        configured_desc, candidate_desc
    )))
}

const SF_NNUE_NAME: &str = "nn-1a298aa575a0.nnue";
const SF_NNUE_SIZE: u64 = 98_511_183;
const SF_NNUE_MISSING: &str =
    "Stockfish 19 需要先下载或导入 NNUE 权重网（nn-1a298aa575a0.nnue）。请前往「引擎」页面，选择 Stockfish 19，在神经网络权重卡片中下载。";

fn valid_sf_nnue(path: &std::path::Path) -> bool {
    match std::fs::metadata(path) {
        Ok(m) if m.is_file() && m.len() > 0 => {
            path.file_name().and_then(|n| n.to_str()) != Some(SF_NNUE_NAME) || m.len() == SF_NNUE_SIZE
        }
        _ => false,
    }
}

fn resolve_sf_nnue(options: &mut Vec<EngineOption>, candidates: &[PathBuf]) -> Result<(), Error> {
    let current = options
        .iter()
        .rev()
        .find(|o| o.name.eq_ignore_ascii_case("EvalFile"))
        .map(|o| o.value.trim().to_string())
        .unwrap_or_default();
    let mut selected = None;
    if !current.is_empty() && valid_sf_nnue(std::path::Path::new(&current)) {
        selected = Some(current);
    }
    if selected.is_none() {
        selected = candidates
            .iter()
            .find(|p| valid_sf_nnue(p))
            .map(|p| p.to_string_lossy().to_string());
    }
    let selected = selected.ok_or_else(|| Error::Message(SF_NNUE_MISSING.to_string()))?;
    options.retain(|o| !o.name.eq_ignore_ascii_case("EvalFile"));
    options.push(EngineOption {
        name: "EvalFile".to_string(),
        value: selected,
    });
    Ok(())
}

/// The bundled Android Stockfish has no embedded network. Resolve a usable external
/// NNUE before starting an analysis, report, or game.
pub(crate) fn prepare_stockfish_options(
    path: &std::path::Path,
    app: &tauri::AppHandle,
    options: &mut Vec<EngineOption>,
) -> Result<(), Error> {
    if !cfg!(target_os = "android") {
        return Ok(());
    }
    if path.file_name().and_then(|n| n.to_str()) != Some("libstockfish.so") {
        return Ok(());
    }
    let mut candidates = Vec::new();
    if let Ok(dir) = app.path().app_data_dir() {
        candidates.push(dir.join("engines").join("weights").join(SF_NNUE_NAME));
    }
    #[cfg(target_os = "android")]
    if let Some(dir) = crate::ANDROID_APP_DATA_DIR.get() {
        candidates.push(dir.join("engines").join("weights").join(SF_NNUE_NAME));
    }
    resolve_sf_nnue(options, &candidates)
}

fn format_engine_failure(
    reason: &str,
    status: Option<std::process::ExitStatus>,
    stderr: &str,
) -> String {
    let mut msg = match status {
        Some(s) => format!("{} ({})", reason, BaseEngine::format_exit_status(Some(s))),
        None => reason.to_string(),
    };
    if !stderr.is_empty() {
        msg.push_str("\nstderr:\n");
        msg.push_str(stderr);
    }
    msg
}

#[tauri::command]
#[specta::specta]
pub async fn get_best_moves(
    id: String,
    engine: String,
    tab: String,
    go_mode: GoMode,
    options: EngineOptions,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<Option<(f32, Vec<BestMoves>)>, Error> {
    let path = PathBuf::from(&engine);

    let key = (tab.clone(), id.clone());

    let setup_validation = parse_fen_and_apply_moves(&options.fen, &options.moves);
    if let Err(e) = setup_validation {
        warn!("Invalid position for engine: {:?}", e);
        if let Some(process) = state.engine_processes.get(&key) {
            let _ = process.lock().await.stop().await;
        }
        return Ok(None);
    }

    let mut options = options;
    prepare_lc0_options(&path, &app, &mut options)?;
    prepare_stockfish_options(&path, &app, &mut options.extra_options)?;

    if state.engine_processes.contains_key(&key) {
        let mut reuse_failed = false;
        {
            if let Some(process) = state.engine_processes.get(&key) {
                let mut process = process.lock().await;
                if options == process.options && go_mode == process.go_mode && process.running {
                    return Ok(Some((
                        process.last_progress,
                        process.last_best_moves.clone(),
                    )));
                }
                if process.stop().await.is_err() {
                    reuse_failed = true;
                }
            } else {
                reuse_failed = true;
            }
        }
        if !reuse_failed {
            // give time for engine to stop and process previous lines
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            if let Some(process) = state.engine_processes.get(&key) {
                let mut process = process.lock().await;
                if process.set_options(options.clone()).await.is_err()
                    || process.go(&go_mode).await.is_err()
                {
                    reuse_failed = true;
                } else {
                    return Ok(None);
                }
            } else {
                reuse_failed = true;
            }
        }
        if reuse_failed {
            warn!("Existing engine process unresponsive; respawning: tab={}, engine={}", tab, engine);
            state.engine_processes.remove(&key);
        }
    }

    let is_lc0 = is_lc0_path(&path);
    let mut fallback_attempted = is_lc0_forced_eigen(&options);

    loop {
        let spawn_res: Result<(EngineProcess, EngineReader), Error> = async {
            let (mut process, reader) = EngineProcess::new(path.clone()).await?;
            process.set_options(options.clone()).await?;
            process.go(&go_mode).await?;
            Ok((process, reader))
        }
        .await;

        let (process, mut reader) = match spawn_res {
            Ok(pair) => pair,
            Err(err) => {
                if is_lc0 && !fallback_attempted {
                    warn!(
                        "Lc0 failed to start ({}); retrying once with Backend=eigen",
                        err
                    );
                    mark_lc0_opencl_failed();
                    fallback_attempted = true;
                    force_lc0_eigen_backend(&mut options);
                    continue;
                }
                return Err(err);
            }
        };

        let process = Arc::new(Mutex::new(process));
        state.engine_processes.insert(key.clone(), process.clone());

        let lim = RateLimiter::direct(Quota::per_second(nonzero!(5u32)));
        let mut received_search_output = false;
        let mut startup_deadline =
            Instant::now() + std::time::Duration::from_secs(LC0_FIRST_OUTPUT_TIMEOUT_SECS);
        let mut failure_reason: Option<String> = None;

        loop {
            let next_line_res = if is_lc0 && !received_search_output {
                let is_running = process.lock().await.running;
                if is_running {
                    let remaining = startup_deadline.saturating_duration_since(Instant::now());
                    if remaining.is_zero() {
                        Err(())
                    } else {
                        match tokio::time::timeout(remaining, reader.next_line()).await {
                            Ok(res) => Ok(res),
                            Err(_) => {
                                if process.lock().await.running {
                                    Err(())
                                } else {
                                    startup_deadline = Instant::now()
                                        + std::time::Duration::from_secs(
                                            LC0_FIRST_OUTPUT_TIMEOUT_SECS,
                                        );
                                    continue;
                                }
                            }
                        }
                    }
                } else {
                    let res = reader.next_line().await;
                    startup_deadline = Instant::now()
                        + std::time::Duration::from_secs(LC0_FIRST_OUTPUT_TIMEOUT_SECS);
                    Ok(res)
                }
            } else {
                Ok(reader.next_line().await)
            };

            let line = match next_line_res {
                Err(()) => {
                    let mut proc = process.lock().await;
                    proc.kill_sync();
                    let stderr = proc.base.recent_stderr_summary(8);
                    failure_reason = Some(format_engine_failure(
                        &format!(
                            "Lc0 timed out after {}s without producing analysis output",
                            LC0_FIRST_OUTPUT_TIMEOUT_SECS
                        ),
                        None,
                        &stderr,
                    ));
                    break;
                }
                Ok(Err(io_err)) => {
                    let mut proc = process.lock().await;
                    if proc.killed_by_user {
                        break;
                    }
                    let status = proc.base.wait_exit_status(300).await;
                    let stderr = proc.base.recent_stderr_summary(8);
                    failure_reason = Some(format_engine_failure(
                        &format!("Engine stdout read error: {}", io_err),
                        status,
                        &stderr,
                    ));
                    break;
                }
                Ok(Ok(None)) => {
                    let mut proc = process.lock().await;
                    if proc.killed_by_user {
                        break;
                    }
                    let status = proc.base.wait_exit_status(300).await;
                    let stderr = proc.base.recent_stderr_summary(8);
                    let unexpected =
                        !received_search_output || status.map(|s| !s.success()).unwrap_or(true);
                    if unexpected {
                        failure_reason = Some(format_engine_failure(
                            "Engine exited unexpectedly",
                            status,
                            &stderr,
                        ));
                    }
                    break;
                }
                Ok(Ok(Some(line))) => line,
            };

            let mut proc = process.lock().await;
            match parse_one(&line) {
                UciMessage::Info(attrs) => {
                    match parse_uci_attrs(attrs, &proc.options.fen.parse()?, &proc.options.moves) {
                        Ok(best_moves) => {
                            received_search_output = true;
                            if best_moves.score.lower_bound == Some(true)
                                || best_moves.score.upper_bound == Some(true)
                            {
                                continue;
                            }
                            let multipv = best_moves.multipv;
                            let cur_depth = best_moves.depth;
                            let cur_nodes = best_moves.nodes;
                            if multipv as usize == proc.best_moves.len() + 1 {
                                proc.best_moves.push(best_moves);
                                if multipv == proc.real_multipv {
                                    if proc.best_moves.iter().all(|x| x.depth == cur_depth)
                                        && cur_depth >= proc.last_depth
                                    {
                                        let progress = match proc.go_mode {
                                            GoMode::Depth(depth) => {
                                                (cur_depth as f64 / depth as f64) * 100.0
                                            }
                                            GoMode::Time(time) => {
                                                (proc.start.elapsed().as_millis() as f64
                                                    / time as f64)
                                                    * 100.0
                                            }
                                            GoMode::Nodes(nodes) => {
                                                (cur_nodes as f64 / nodes as f64) * 100.0
                                            }
                                            GoMode::PlayersTime(_) => 99.99,
                                            GoMode::Infinite => 99.99,
                                        };
                                        proc.last_depth = cur_depth;
                                        proc.last_best_moves = proc.best_moves.clone();
                                        proc.last_progress = progress as f32;
                                        if lim.check().is_ok() {
                                            BestMovesPayload {
                                                best_lines: proc.best_moves.clone(),
                                                engine: id.clone(),
                                                tab: tab.clone(),
                                                fen: proc.options.fen.clone(),
                                                moves: proc.options.moves.clone(),
                                                progress,
                                            }
                                            .emit(&app)?;
                                        }
                                    }
                                    proc.best_moves.clear();
                                }
                            }
                        }
                        Err(e) => match e {
                            Error::NoMovesFound => {}
                            _ => {
                                warn!("Failed to parse info line: {}, error: {:?}", line, e);
                            }
                        },
                    }
                }
                UciMessage::BestMove { .. } => {
                    received_search_output = true;
                    BestMovesPayload {
                        best_lines: proc.last_best_moves.clone(),
                        engine: id.clone(),
                        tab: tab.clone(),
                        fen: proc.options.fen.clone(),
                        moves: proc.options.moves.clone(),
                        progress: 100.0,
                    }
                    .emit(&app)?;
                    proc.last_progress = 100.0;
                    proc.running = false;
                }
                _ => {}
            }
            proc.base.log_engine(&line);
        }

        info!("Engine process finished: tab: {}, engine: {}", tab, engine);
        state
            .engine_processes
            .remove_if(&key, |_, v| Arc::ptr_eq(v, &process));

        if let Some(reason) = failure_reason {
            if is_lc0 && !received_search_output && !fallback_attempted {
                warn!(
                    "Lc0 failed before producing analysis ({}); retrying once with Backend=eigen",
                    reason
                );
                mark_lc0_opencl_failed();
                fallback_attempted = true;
                force_lc0_eigen_backend(&mut options);
                continue;
            }
            return Err(Error::Message(reason));
        }

        return Ok(None);
    }
}

#[derive(Serialize, Debug, Default, Type)]
pub struct MoveAnalysis {
    best: Vec<BestMoves>,
    novelty: bool,
    is_sacrifice: bool,
}

#[derive(Deserialize, Debug, Default, Type)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisOptions {
    pub fen: String,
    pub moves: Vec<String>,
    pub annotate_novelties: bool,
    pub reference_db: Option<PathBuf>,
    pub reversed: bool,
}

#[tauri::command]
#[specta::specta]
pub async fn cancel_analysis(id: String, state: tauri::State<'_, AppState>) -> Result<(), Error> {
    if let Some(flag) = state.analysis_cancel_flags.get(&id) {
        flag.store(true, Ordering::SeqCst);
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn analyze_game(
    id: String,
    engine: String,
    go_mode: GoMode,
    options: AnalysisOptions,
    uci_options: Vec<EngineOption>,
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<Vec<MoveAnalysis>, Error> {
    let _keep_alive = crate::android_keepalive::acquire(format!("review:{}", id), "EnCroissant-Go 正在后台分析对局");
    let cancel_flag = Arc::new(AtomicBool::new(false));
    state
        .analysis_cancel_flags
        .insert(id.clone(), cancel_flag.clone());

    let path = PathBuf::from(&engine);
    let mut analysis: Vec<MoveAnalysis> = Vec::new();

    let mut prepared_uci_options = EngineOptions {
        fen: options.fen.clone(),
        moves: Vec::new(),
        extra_options: uci_options,
    };
    prepare_lc0_options(&path, &app, &mut prepared_uci_options)?;
    prepare_stockfish_options(&path, &app, &mut prepared_uci_options.extra_options)?;
    let uci_options = prepared_uci_options.extra_options;

    let (mut proc, mut reader) = EngineProcess::new(path).await?;

    let fen = Fen::from_ascii(options.fen.as_bytes())?;
    let setup = fen.as_setup().clone();
    let castling_mode = CastlingMode::detect(&setup);

    let mut chess: Chess = setup.position(castling_mode)?;
    let mut fens: Vec<(Fen, Vec<String>, bool)> = vec![(fen, vec![], false)];

    options
        .moves
        .iter()
        .enumerate()
        .try_for_each(|(i, m)| -> Result<(), Error> {
            let uci = UciMove::from_ascii(m.as_bytes())?;
            let m = uci.to_move(&chess)?;
            let previous_pos = chess.clone();
            chess.play_unchecked(m);
            let current_pos = chess.clone();
            if !chess.is_game_over() {
                let prev_eval = naive_eval(&previous_pos);
                let cur_eval = -naive_eval(&current_pos);
                fens.push((
                    Fen::from_position(&current_pos, EnPassantMode::Legal),
                    options.moves.clone().into_iter().take(i + 1).collect(),
                    prev_eval > cur_eval + 100,
                ));
            }
            Ok(())
        })?;

    if options.reversed {
        fens.reverse();
    }

    let mut novelty_found = false;

    for (i, (_, moves, _)) in fens.iter().enumerate() {
        if cancel_flag.load(Ordering::SeqCst) {
            proc.kill().await?;
            state.analysis_cancel_flags.remove(&id);
            return Err(Error::AnalysisCancelled);
        }

        update_progress(
            &state.progress_state,
            &app,
            id.clone(),
            (i as f32 / fens.len() as f32) * 100.0,
            false,
        )?;

        let mut extra_options = uci_options.clone();
        if !extra_options.iter().any(|x| x.name == "MultiPV") {
            extra_options.push(EngineOption {
                name: "MultiPV".to_string(),
                value: "2".to_string(),
            });
        } else {
            extra_options.iter_mut().for_each(|x| {
                if x.name == "MultiPV" {
                    x.value = "2".to_string();
                }
            });
        }

        proc.set_options(EngineOptions {
            fen: options.fen.clone(),
            moves: moves.clone(),
            extra_options,
        })
        .await?;

        proc.go(&go_mode).await?;

        let mut current_analysis = MoveAnalysis::default();
        while let Ok(Some(line)) = reader.next_line().await {
            match parse_one(&line) {
                UciMessage::Info(attrs) => {
                    if let Ok(best_moves) =
                        parse_uci_attrs(attrs, &proc.options.fen.parse()?, moves)
                    {
                        let multipv = best_moves.multipv;
                        let cur_depth = best_moves.depth;
                        if multipv as usize == proc.best_moves.len() + 1 {
                            proc.best_moves.push(best_moves);
                            if multipv == proc.real_multipv {
                                if proc.best_moves.iter().all(|x| x.depth == cur_depth)
                                    && cur_depth >= proc.last_depth
                                {
                                    current_analysis.best = proc.best_moves.clone();
                                    proc.last_depth = cur_depth;
                                }
                                assert_eq!(proc.best_moves.len(), proc.real_multipv as usize);
                                proc.best_moves.clear();
                            }
                        }
                    }
                }
                UciMessage::BestMove { .. } => {
                    break;
                }
                _ => {}
            }
        }
        analysis.push(current_analysis);
    }

    if options.reversed {
        analysis.reverse();
        fens.reverse();
    }

    for (i, analysis) in analysis.iter_mut().enumerate() {
        let fen = &fens[i].0;
        // let query = PositionQuery::exact_from_fen(&fen.to_string())?;
        let query = PositionQueryJs {
            fen: fen.to_string(),
            type_: "exact".to_string(),
        };

        analysis.is_sacrifice = fens[i].2;
        if options.annotate_novelties && !novelty_found {
            if let Some(reference) = options.reference_db.clone() {
                analysis.novelty = !is_position_in_db(
                    reference,
                    GameQuery::new().position(query.clone()).clone(),
                    state.clone(),
                )
                .await?;
                if analysis.novelty {
                    novelty_found = true;
                }
            } else {
                return Err(Error::MissingReferenceDatabase);
            }
        }
    }
    update_progress(&state.progress_state, &app, id.clone(), 100.0, true)?;
    state.analysis_cancel_flags.remove(&id);
    Ok(analysis)
}

fn count_material(position: &Chess) -> i32 {
    if position.is_checkmate() {
        return -10000;
    }
    let material: ByColor<i32> = position.board().material().map(|p| {
        p.pawn as i32 * piece_value(Role::Pawn)
            + p.knight as i32 * piece_value(Role::Knight)
            + p.bishop as i32 * piece_value(Role::Bishop)
            + p.rook as i32 * piece_value(Role::Rook)
            + p.queen as i32 * piece_value(Role::Queen)
    });
    if position.turn() == Color::White {
        material.white - material.black
    } else {
        material.black - material.white
    }
}

fn piece_value(role: Role) -> i32 {
    match role {
        Role::Pawn => 90,
        Role::Knight => 300,
        Role::Bishop => 300,
        Role::Rook => 500,
        Role::Queen => 1000,
        _ => 0,
    }
}

fn qsearch(position: &Chess, mut alpha: i32, beta: i32) -> i32 {
    let stand_pat = count_material(position);

    if stand_pat >= beta {
        return beta;
    }
    if alpha < stand_pat {
        alpha = stand_pat;
    }
    let legal_moves = position.legal_moves();
    let mut captures: Vec<_> = legal_moves.iter().filter(|m| m.is_capture()).collect();

    captures.sort_by(|a, b| {
        let a_value = piece_value(a.capture().unwrap());
        let b_value = piece_value(b.capture().unwrap());
        b_value.cmp(&a_value)
    });

    for capture in captures {
        let mut new_position = position.clone();
        new_position.play_unchecked(*capture);
        let score = -qsearch(&new_position, -beta, -alpha);
        if score >= beta {
            return beta;
        }
        if score > alpha {
            alpha = score;
        }
    }

    alpha
}

fn naive_eval(pos: &Chess) -> i32 {
    pos.legal_moves()
        .iter()
        .map(|mv| {
            let mut new_position = pos.clone();
            new_position.play_unchecked(*mv);
            -qsearch(&new_position, i32::MIN, i32::MAX)
        })
        .max()
        .unwrap_or(i32::MIN)
}

#[cfg(test)]
mod tests {
    use shakmaty::FromSetup;

    use super::*;

    fn pos(fen: &str) -> Chess {
        let fen: Fen = fen.parse().unwrap();
        Chess::from_setup(fen.into_setup(), CastlingMode::Chess960).unwrap()
    }

    #[test]
    fn eval_start_pos() {
        assert_eq!(naive_eval(&Chess::default()), 0);
    }

    #[test]
    fn eval_scandi() {
        let position = pos("rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2");
        assert_eq!(naive_eval(&position), 0);
    }

    #[test]
    fn eval_hanging_pawn() {
        let position = pos("r1bqkbnr/ppp1pppp/2n5/1B1p4/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3");
        assert_eq!(naive_eval(&position), 90);
    }

    #[test]
    fn eval_complex_center() {
        let position = pos("r1bqkbnr/ppp2ppp/2n5/1B1pp3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4");
        assert_eq!(naive_eval(&position), 90);
    }

    #[test]
    fn eval_in_check() {
        let position = pos("r1bqkbnr/ppp2ppp/2B5/3pp3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 0 4");
        assert_eq!(naive_eval(&position), -90);
    }

    #[test]
    fn eval_rook_stack() {
        let position = pos("rnrq4/8/8/1R6/1R6/1R5K/1Q6/7k w - - 0 1");
        assert_eq!(naive_eval(&position), 10000);
    }

    #[test]
    fn eval_rook_stack2() {
        let position = pos("rnrq4/8/8/1R6/1Q6/1R5K/1R6/7k w - - 0 1");
        assert_eq!(naive_eval(&position), 10000);
    }

    #[test]
    fn eval_opera_game1() {
        let position = pos("4kb1r/p2rqppp/5n2/1B2p1B1/4P3/1Q6/PPP2PPP/2K4R w k - 0 14");
        assert_eq!(naive_eval(&position), -120);
    }

    #[test]
    fn eval_opera_game2() {
        let position = pos("4kb1r/p2rqppp/5n2/1B2p1B1/4P3/1Q6/PPP2PPP/2KR4 b k - 1 14");
        assert_eq!(naive_eval(&position), 20);
    }

    #[test]
    fn parse_uci_attrs_keeps_node_counts_above_u32_max() {
        let UciMessage::Info(attrs) =
            parse_one("info depth 40 nodes 10400457464 nps 9000000 score cp 20 pv e2e4")
        else {
            panic!("not an info line");
        };
        let fen = Fen::from_position(&Chess::default(), EnPassantMode::Legal);
        let best_moves = parse_uci_attrs(attrs, &fen, &[]).unwrap();
        assert_eq!(best_moves.nodes, 10_400_457_464);
    }

    #[test]
    fn parse_uci_attrs_inverts_score_for_black_to_move() {
        let UciMessage::Info(attrs) =
            parse_one("info depth 5 nodes 1200 nps 1000 score cp -35 pv e7e5")
        else {
            panic!("not an info line");
        };
        let fen = Fen::from_position(&Chess::default(), EnPassantMode::Legal);
        let best_moves = parse_uci_attrs(attrs, &fen, &["e2e4".to_string()]).unwrap();
        assert_eq!(best_moves.san_moves, vec!["e5"]);
        assert_eq!(best_moves.score.value, ScoreValue::Cp(35));
    }

    #[test]
    fn lc0_opencl_fallback_rewrites_opencl_and_unset_to_eigen() {
        let mut opts = vec![
            EngineOption {
                name: "Backend".to_string(),
                value: "opencl".to_string(),
            },
            EngineOption {
                name: "MultiPV".to_string(),
                value: "3".to_string(),
            },
        ];
        apply_lc0_opencl_fallback_if_needed(&mut opts, false);
        assert_eq!(opts[0].value, "opencl");

        apply_lc0_opencl_fallback_if_needed(&mut opts, true);
        assert_eq!(opts[0].value, "eigen");

        let mut explicit_other = vec![EngineOption {
            name: "Backend".to_string(),
            value: "random".to_string(),
        }];
        apply_lc0_opencl_fallback_if_needed(&mut explicit_other, true);
        assert_eq!(explicit_other[0].value, "random");

        let mut unset: Vec<EngineOption> = Vec::new();
        apply_lc0_opencl_fallback_if_needed(&mut unset, true);
        assert_eq!(unset.len(), 1);
        assert_eq!(unset[0].name, "Backend");
        assert_eq!(unset[0].value, "eigen");
    }
}

#[derive(Type, Default, Serialize, Debug)]
pub struct EngineConfig {
    pub name: String,
    pub options: Vec<UciOptionConfig>,
}

#[tauri::command]
#[specta::specta]
pub async fn get_engine_config(path: PathBuf) -> Result<EngineConfig, Error> {
    let mut base = BaseEngine::spawn(path).await?;

    base.send("uci").await?;

    let mut config = EngineConfig::default();

    let reader = base.reader_mut().ok_or(Error::EngineDisconnected)?;
    while let Some(line) = reader.next_line().await? {
        if let UciMessage::Id {
            name: Some(name),
            author: _,
        } = parse_one(&line)
        {
            config.name = name;
        }
        if let UciMessage::Option(opt) = parse_one(&line) {
            config.options.push(opt);
        }
        if let UciMessage::UciOk = parse_one(&line) {
            break;
        }
    }
    println!("{:?}", config);
    base.quit().await?;
    Ok(config)
}
