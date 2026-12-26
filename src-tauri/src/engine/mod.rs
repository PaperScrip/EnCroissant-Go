#[cfg(target_os = "android")]
mod embedded_lc0;
mod process;
mod types;
mod uci;

pub use process::{BaseEngine, EngineLog, EngineReader};
pub use types::{EngineOption, GoMode, PlayersTime};
pub use uci::{normalize_uci_moves_for_fen, parse_fen_and_apply_moves, parse_fen_to_position};
