use dep::aztec::{
    macros::notes::note,
    protocol_types::traits::{Deserialize, Hash, Packable, Serialize, ToField},
};

#[derive(Eq, Serialize, Packable, Deserialize)]
#[note]
pub struct BoolNote {
    pub boolean: bool,
}

// NOTE: is_note_nullified has been removed.
// Disabling/nullification checking is not supported due to the "devil's proof" problem.
// See private-state-security-analysis.md for details.
