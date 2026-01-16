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
    pub new_authmod_address: AztecAddress,
    owner: AztecAddress,
    randomness: Field,
}

impl RecoveryNote {
  pub fn new(mpk_hash: Field, email_hash: Field, delay: Field, expiry: Field, new_authmod_address: AztecAddress, owner: AztecAddress) -> Self {
    let randomness = unsafe { random()};
    RecoveryNote { mpk_hash, email_hash, delay, expiry, new_authmod_address, owner, randomness }
  }
}

#[derive(Eq, Serialize, Packable)]
pub struct ProposedRecovery {
    pub valid_from: u64,  // timestamp + delay
    pub valid_until: u64, // timestamp + expiry
}

impl ProposedRecovery {
  pub fn new(valid_from: u64, valid_until: u64) -> Self {
    ProposedRecovery { valid_from, valid_until }
  }
}

#[derive(Eq, Serialize, Packable)]
pub struct RecoveryConfig {
    pub admin: AztecAddress,
    pub email_registry_address: AztecAddress,
    pub minimum_delay: u64,
    pub maximum_delay: u64,
    pub minimum_expiry: u64,
    pub maximum_expiry: u64,
}

impl RecoveryConfig {
  pub fn new(admin: AztecAddress, email_registry_address: AztecAddress, minimum_delay: u64, maximum_delay: u64, minimum_expiry: u64, maximum_expiry: u64) -> Self {
    RecoveryConfig { admin, email_registry_address, minimum_delay, maximum_delay, minimum_expiry, maximum_expiry }
  }
}