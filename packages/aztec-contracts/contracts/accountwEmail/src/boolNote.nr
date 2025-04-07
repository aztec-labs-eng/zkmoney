use dep::aztec::{
    macros::notes::note, oracle::random::random, protocol_types::address::AztecAddress,
};


// Stores an ECDSA public key composed of two 32-byte elements
// TODO: Do we need to include a nonce, in case we want to read/nullify/recreate with the same pubkey value?
#[note]
#[derive(Eq)]
pub struct BoolNote {
    boolean: bool,
    owner: AztecAddress,
    randomness: Field,
}

impl BoolNote {
  pub fn new(boolean: bool, owner: AztecAddress) -> Self {
    let randomness = unsafe { random()};
    BoolNote { boolean, owner, randomness }
  }

  pub fn get_bool(self) -> bool {
    self.boolean
  }
}