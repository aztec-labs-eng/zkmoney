use dep::aztec::{
    macros::notes::note,
    protocol_types::traits::{Deserialize, Hash, Packable, Serialize, ToField},
};

#[derive(Eq, Serialize, Packable, Deserialize)]
#[note]
pub struct BoolNote {
    pub boolean: bool,
}

/// Module note for tracking module status.
#[derive(Eq, Serialize, Packable, Deserialize)]
#[note]
pub struct ModuleNote {
    pub module_id: u8
}