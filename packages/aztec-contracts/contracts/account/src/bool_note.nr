use dep::aztec::{
    macros::notes::note, oracle::random::random,
    protocol_types::{
      address::AztecAddress,
      traits::{Serialize, Packable, Deserialize},
    },

};


#[derive(Eq, Serialize, Packable, Deserialize)]
#[note]
pub struct BoolNote {
    pub boolean: bool,
}
