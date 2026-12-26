#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DecodeError {
    NoErrorNoValue = 0,
    EmptyBlob = 1,
    InvalidCompressionLevel = 2,
    InvalidEncodedGameConstructionData = 3,
    InvalidDataDuringDecoding = 4,
}

impl std::fmt::Display for DecodeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{self:?}")
    }
}

impl std::error::Error for DecodeError {}

impl From<aix_chess_compression::EncodedGameConstructionError> for DecodeError {
    fn from(e: aix_chess_compression::EncodedGameConstructionError) -> Self {
        match e {
            aix_chess_compression::EncodedGameConstructionError::EmptyData => {
                DecodeError::EmptyBlob
            }
            aix_chess_compression::EncodedGameConstructionError::InvalidCompressionLevel => {
                DecodeError::InvalidCompressionLevel
            }
            aix_chess_compression::EncodedGameConstructionError::InvalidData => {
                DecodeError::InvalidEncodedGameConstructionData
            }
        }
    }
}

impl From<aix_chess_compression::DecodeError> for DecodeError {
    fn from(_: aix_chess_compression::DecodeError) -> Self {
        DecodeError::InvalidDataDuringDecoding
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScoutfishQueryParseError {
    InvalidPiece = 1,
    InvalidImbalanceFormat = 2,
    InvalidMaterialFormat = 3,
    InvalidSideToMove = 4,
    InvalidSan = 5,
    InvalidSyntaxOrStructure = 6,
}

impl std::fmt::Display for ScoutfishQueryParseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{self:?}")
    }
}

impl std::error::Error for ScoutfishQueryParseError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Subfen {
    pub white: u64,
    pub black: u64,
    pub king: u64,
    pub queen: u64,
    pub rook: u64,
    pub bishop: u64,
    pub knight: u64,
    pub pawn: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Fen {
    pub white: u64,
    pub black: u64,
    pub king: u64,
    pub queen: u64,
    pub rook: u64,
    pub bishop: u64,
    pub knight: u64,
    pub pawn: u64,
    pub white_to_move: bool,
    pub castling_rights: u64,
    pub ep_square: i8,
}
