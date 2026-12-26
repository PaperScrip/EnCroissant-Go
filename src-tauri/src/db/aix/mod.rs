mod scoutfish;
mod subfen;
mod types;

use std::error::Error as StdError;

use aix_chess_compression::EncodedGame;
use duckdb::{
    core::{DataChunkHandle, Inserter, LogicalTypeId},
    ffi::duckdb_string_t,
    types::DuckString,
    vscalar::{ScalarFunctionSignature, VScalar},
    vtab::arrow::WritableVector,
    Connection,
};

use self::scoutfish::Query as ScoutfishQuery;
use self::types::{DecodeError, Fen};

fn parse_target_fen(target: &str) -> Result<Fen, Box<dyn StdError>> {
    subfen::try_parse_fen(target.as_bytes())
        .map_err(|e| format!("failed to parse fen '{target}': {e}").into())
}

struct AixMatchesFen;

impl VScalar for AixMatchesFen {
    type State = ();

    fn invoke(
        _: &Self::State,
        input: &mut DataChunkHandle,
        output: &mut dyn WritableVector,
    ) -> Result<(), Box<dyn StdError>> {
        let len = input.len();
        let game_vec = input.flat_vector(0);
        let fen_vec = input.flat_vector(1);
        let start_vec = input.flat_vector(2);

        let games = unsafe { game_vec.as_slice_with_len::<duckdb_string_t>(len) };
        let targets = unsafe { fen_vec.as_slice_with_len::<duckdb_string_t>(len) };
        let starts = unsafe { start_vec.as_slice_with_len::<duckdb_string_t>(len) };

        let mut out_vec = output.flat_vector();
        let out_ptr = unsafe { out_vec.as_mut_ptr::<bool>() };

        let mut cached_target: Option<(String, Fen)> = None;

        for i in 0..len {
            if game_vec.row_is_null(i as u64) || fen_vec.row_is_null(i as u64) {
                out_vec.set_null(i);
                continue;
            }

            let mut target_raw = targets[i];
            let target_str = DuckString::new(&mut target_raw).as_str();
            let parsed_fen = match &cached_target {
                Some((prev, f)) if prev == target_str.as_ref() => *f,
                _ => {
                    let f = parse_target_fen(target_str.as_ref())?;
                    cached_target = Some((target_str.into_owned(), f));
                    f
                }
            };

            let mut game_raw = games[i];
            let game_bytes = DuckString::new(&mut game_raw).as_bytes();

            let matched = if start_vec.row_is_null(i as u64) {
                subfen::matches_fen(parsed_fen, game_bytes)
            } else {
                let mut start_raw = starts[i];
                let start_str = DuckString::new(&mut start_raw).as_str();
                if start_str.is_empty() {
                    subfen::matches_fen(parsed_fen, game_bytes)
                } else {
                    subfen::matches_fen_with_initial_fen(
                        parsed_fen,
                        game_bytes,
                        Some(start_str.as_ref()),
                    )
                }
            }
            .map_err(|e| format!("matches_fen decode error: {e}"))?;

            unsafe { *out_ptr.add(i) = matched; }
        }

        Ok(())
    }

    fn signatures() -> Vec<ScalarFunctionSignature> {
        vec![ScalarFunctionSignature::exact(
            vec![
                LogicalTypeId::Blob.into(),
                LogicalTypeId::Varchar.into(),
                LogicalTypeId::Varchar.into(),
            ],
            LogicalTypeId::Boolean.into(),
        )]
    }
}

struct AixScoutfishQuery;

impl VScalar for AixScoutfishQuery {
    type State = ();

    fn invoke(
        _: &Self::State,
        input: &mut DataChunkHandle,
        output: &mut dyn WritableVector,
    ) -> Result<(), Box<dyn StdError>> {
        let len = input.len();
        let game_vec = input.flat_vector(0);
        let query_vec = input.flat_vector(1);
        let start_vec = input.flat_vector(2);

        let games = unsafe { game_vec.as_slice_with_len::<duckdb_string_t>(len) };
        let queries = unsafe { query_vec.as_slice_with_len::<duckdb_string_t>(len) };
        let starts = unsafe { start_vec.as_slice_with_len::<duckdb_string_t>(len) };

        let mut out_vec = output.flat_vector();
        let out_ptr = unsafe { out_vec.as_mut_ptr::<bool>() };

        let mut cached_query: Option<(String, ScoutfishQuery)> = None;

        for i in 0..len {
            if game_vec.row_is_null(i as u64) || query_vec.row_is_null(i as u64) {
                out_vec.set_null(i);
                continue;
            }

            let mut query_raw = queries[i];
            let query_str = DuckString::new(&mut query_raw).as_str();
            let need_parse = match &cached_query {
                Some((prev, _)) => prev != query_str.as_ref(),
                None => true,
            };
            if need_parse {
                let parsed = ScoutfishQuery::parse(query_str.as_bytes())
                    .map_err(|e| format!("failed to parse scoutfish query: {e}"))?;
                cached_query = Some((query_str.into_owned(), parsed));
            }
            let query = &cached_query.as_ref().unwrap().1;

            let mut game_raw = games[i];
            let game_bytes = DuckString::new(&mut game_raw).as_bytes();
            let encoded = EncodedGame::from_bytes(game_bytes)
                .map_err(|e| format!("scoutfish_query decode error: {:?}", DecodeError::from(e)))?;

            let (matched, _) = if start_vec.row_is_null(i as u64) {
                query.apply(&encoded, false)
            } else {
                let mut start_raw = starts[i];
                let start_str = DuckString::new(&mut start_raw).as_str();
                if start_str.is_empty() {
                    query.apply(&encoded, false)
                } else {
                    query.apply_with_initial_fen(&encoded, false, Some(start_str.as_ref()))
                }
            }
            .map_err(|e| format!("scoutfish_query decode error: {e}"))?;

            unsafe { *out_ptr.add(i) = matched; }
        }

        Ok(())
    }

    fn signatures() -> Vec<ScalarFunctionSignature> {
        vec![ScalarFunctionSignature::exact(
            vec![
                LogicalTypeId::Blob.into(),
                LogicalTypeId::Varchar.into(),
                LogicalTypeId::Varchar.into(),
            ],
            LogicalTypeId::Boolean.into(),
        )]
    }
}

struct AixNextMoveAtFen;

impl VScalar for AixNextMoveAtFen {
    type State = ();

    fn invoke(
        _: &Self::State,
        input: &mut DataChunkHandle,
        output: &mut dyn WritableVector,
    ) -> Result<(), Box<dyn StdError>> {
        let len = input.len();
        let game_vec = input.flat_vector(0);
        let fen_vec = input.flat_vector(1);
        let start_vec = input.flat_vector(2);

        let games = unsafe { game_vec.as_slice_with_len::<duckdb_string_t>(len) };
        let targets = unsafe { fen_vec.as_slice_with_len::<duckdb_string_t>(len) };
        let starts = unsafe { start_vec.as_slice_with_len::<duckdb_string_t>(len) };

        let mut out_vec = output.flat_vector();

        let mut cached_target: Option<(String, Fen)> = None;

        for i in 0..len {
            if game_vec.row_is_null(i as u64) || fen_vec.row_is_null(i as u64) {
                out_vec.set_null(i);
                continue;
            }

            let mut target_raw = targets[i];
            let target_str = DuckString::new(&mut target_raw).as_str();
            let parsed_fen = match &cached_target {
                Some((prev, f)) if prev == target_str.as_ref() => *f,
                _ => {
                    let f = parse_target_fen(target_str.as_ref())?;
                    cached_target = Some((target_str.into_owned(), f));
                    f
                }
            };

            let mut game_raw = games[i];
            let game_bytes = DuckString::new(&mut game_raw).as_bytes();

            let next_res = if start_vec.row_is_null(i as u64) {
                subfen::next_move_at_fen(&parsed_fen, game_bytes, None)
            } else {
                let mut start_raw = starts[i];
                let start_str = DuckString::new(&mut start_raw).as_str();
                if start_str.is_empty() {
                    subfen::next_move_at_fen(&parsed_fen, game_bytes, None)
                } else {
                    subfen::next_move_at_fen(&parsed_fen, game_bytes, Some(start_str.as_ref()))
                }
            };

            match next_res {
                Err(DecodeError::NoErrorNoValue) => {
                    out_vec.set_null(i);
                }
                Err(e) => {
                    return Err(format!("next_move_at_fen decode error: {e}").into());
                }
                Ok(0) => {
                    out_vec.insert(i, "*");
                }
                Ok(val) => {
                    let code = val - 1;
                    let from = (code & 63) as u8;
                    let to = ((code >> 6) & 63) as u8;
                    let promotion = (code >> 12) as u8;
                    let uci = [
                        b'a' + (from % 8),
                        b'1' + (from / 8),
                        b'a' + (to % 8),
                        b'1' + (to / 8),
                        promotion,
                    ];
                    let uci_len = if promotion != 0 { 5 } else { 4 };
                    let uci_str = std::str::from_utf8(&uci[..uci_len])
                        .map_err(|e| format!("invalid uci bytes: {e}"))?;
                    out_vec.insert(i, uci_str);
                }
            }
        }

        Ok(())
    }

    fn signatures() -> Vec<ScalarFunctionSignature> {
        vec![ScalarFunctionSignature::exact(
            vec![
                LogicalTypeId::Blob.into(),
                LogicalTypeId::Varchar.into(),
                LogicalTypeId::Varchar.into(),
            ],
            LogicalTypeId::Varchar.into(),
        )]
    }
}

/// Register the pure-Rust `matches_fen`, `scoutfish_query`, and `next_move_at_fen`
/// SQL functions on a DuckDB connection without loading an external `.duckdb_extension`.
pub fn register_aix_functions(conn: &Connection) -> Result<(), duckdb::Error> {
    conn.register_scalar_function::<AixMatchesFen>("__aix_matches_fen")?;
    conn.register_scalar_function::<AixScoutfishQuery>("__aix_scoutfish_query")?;
    conn.register_scalar_function::<AixNextMoveAtFen>("__aix_next_move_at_fen")?;
    conn.execute_batch(
        "CREATE OR REPLACE TEMP MACRO matches_fen(m, target, start_fen := '') AS
            __aix_matches_fen(m, target, COALESCE(start_fen, ''));
         CREATE OR REPLACE TEMP MACRO scoutfish_query(m, query, start_fen := '') AS
            __aix_scoutfish_query(m, query, COALESCE(start_fen, ''));
         CREATE OR REPLACE TEMP MACRO next_move_at_fen(m, target, start_fen := '') AS
            __aix_next_move_at_fen(m, target, COALESCE(start_fen, ''));",
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use aix_chess_compression::{CompressionLevel, Encode, Encoder};
    use duckdb::params;
    use shakmaty::{san::San, Chess, Position};

    fn encode_san_moves(sans: &[&str], initial_fen: Option<&str>) -> Vec<u8> {
        let mut pos: Chess = match initial_fen {
            Some(f) => {
                let parsed = shakmaty::fen::Fen::from_ascii(f.as_bytes()).unwrap();
                parsed
                    .into_position(shakmaty::CastlingMode::Standard)
                    .unwrap()
            }
            None => Chess::default(),
        };
        let mut encoder = Encoder::new(CompressionLevel::Low);
        for san_str in sans {
            let san: San = san_str.parse().unwrap();
            let mv = san.to_move(&pos).unwrap();
            encoder.encode_move(mv).unwrap();
            pos.play_unchecked(mv);
        }
        encoder.finish().into_bytes()
    }

    #[test]
    fn test_matches_fen_and_next_move_at_fen_standard_and_custom_start() {
        let conn = Connection::open_in_memory().unwrap();
        register_aix_functions(&conn).unwrap();

        conn.execute_batch(
            "CREATE TABLE games (id INTEGER, fen VARCHAR, movedata BLOB);",
        )
        .unwrap();

        let g1 = encode_san_moves(&["e4", "e5", "Nf3", "Nc6", "Bb5"], None);
        let g2 = encode_san_moves(&["d4", "d5", "c4"], None);
        // Custom start FEN where White can promote on e8
        let custom_fen = "k7/4P3/8/8/8/8/8/4K3 w - - 0 1";
        let g3 = encode_san_moves(&["e8=Q+"], Some(custom_fen));

        conn.execute(
            "INSERT INTO games VALUES (1, NULL, ?), (2, NULL, ?), (3, ?, ?)",
            params![g1, g2, custom_fen, g3],
        )
        .unwrap();

        let start_fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
        let after_e4_e5 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
        let after_bb5 = "r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3";

        // 1. matches_fen with 3 args (including NULL fen column!)
        let count_e4_e5: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM games WHERE matches_fen(movedata, ?, fen)",
                params![after_e4_e5],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count_e4_e5, 1);

        // 2. matches_fen with 2 args
        let m2: bool = conn
            .query_row(
                "SELECT matches_fen(movedata, ?) FROM games WHERE id = 1",
                params![after_e4_e5],
                |r| r.get(0),
            )
            .unwrap();
        assert!(m2);

        // 3. next_move_at_fen from start position -> e2e4 for g1, d2d4 for g2, NULL for g3
        let mut stmt = conn
            .prepare("SELECT id, next_move_at_fen(movedata, ?, fen) FROM games ORDER BY id")
            .unwrap();
        let rows: Vec<(i32, Option<String>)> = stmt
            .query_map(params![start_fen], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(
            rows,
            vec![
                (1, Some("e2e4".to_string())),
                (2, Some("d2d4".to_string())),
                (3, None),
            ]
        );

        // 4. next_move_at_fen at final position of g1 -> "*"
        let end_move: Option<String> = conn
            .query_row(
                "SELECT next_move_at_fen(movedata, ?, fen) FROM games WHERE id = 1",
                params![after_bb5],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(end_move, Some("*".to_string()));

        // 5. next_move_at_fen on custom FEN with promotion -> "e7e8q"
        let promo_move: Option<String> = conn
            .query_row(
                "SELECT next_move_at_fen(movedata, ?, fen) FROM games WHERE id = 3",
                params![custom_fen],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(promo_move, Some("e7e8q".to_string()));
    }

    #[test]
    fn test_scoutfish_query_sql() {
        let conn = Connection::open_in_memory().unwrap();
        register_aix_functions(&conn).unwrap();

        conn.execute_batch(
            "CREATE TABLE games (id INTEGER, fen VARCHAR, movedata BLOB);",
        )
        .unwrap();

        let g1 = encode_san_moves(&["e4", "e5", "Nf3", "Nc6", "Bb5"], None);
        let g2 = encode_san_moves(&["d4", "d5", "c4"], None);

        conn.execute(
            "INSERT INTO games VALUES (1, NULL, ?), (2, NULL, ?)",
            params![g1, g2],
        )
        .unwrap();

        // Scoutfish query matching White bishop on b5 (sub-fen)
        let q_bb5 = r#"{"sub-fen": "8/8/8/1B6/8/8/8/8"}"#;
        let ids: Vec<i32> = conn
            .prepare("SELECT id FROM games WHERE scoutfish_query(movedata, ?, fen) ORDER BY id")
            .unwrap()
            .query_map(params![q_bb5], |r| r.get(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(ids, vec![1]);

        // Scoutfish query matching white move "c4"
        let q_c4 = r#"{"white-move": "c4"}"#;
        let ids2: Vec<i32> = conn
            .prepare("SELECT id FROM games WHERE scoutfish_query(movedata, ?, fen) ORDER BY id")
            .unwrap()
            .query_map(params![q_c4], |r| r.get(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(ids2, vec![2]);

        // 2-argument call without start_fen
        let m_2arg: bool = conn
            .query_row(
                "SELECT scoutfish_query(movedata, ?) FROM games WHERE id = 1",
                params![q_bb5],
                |r| r.get(0),
            )
            .unwrap();
        assert!(m_2arg);
    }
}
