use dep::aztec::{
    macros::notes::note, oracle::random::random, 
    protocol_types::{
      address::AztecAddress,
      traits::{Serialize, Packable},
    },
   
};


#[derive(Eq, Serialize, Packable)]
#[note]
pub struct RecoveryNote {
    pub mpk_hash: Field,
    pub email_hash: Field,
    pub delay: Field,
    pub expiry: Field,
    owner: AztecAddress,
    randomness: Field,
}

impl RecoveryNote {
  pub fn new(mpk_hash: Field, email_hash: Field, delay: Field, expiry: Field, owner: AztecAddress) -> Self {
    let randomness = unsafe { random()};
    RecoveryNote { mpk_hash, email_hash, delay, expiry, owner, randomness }
  }
}

#[derive(Eq, Serialize, Packable)]
pub struct ProposedRecovery {
    pub valid_from: Field,  // timestamp + delay
    pub valid_until: Field, // timestamp + expiry
}

impl ProposedRecovery {
  pub fn new(valid_from: Field, valid_until: Field) -> Self {
    ProposedRecovery { valid_from, valid_until }
  }
}