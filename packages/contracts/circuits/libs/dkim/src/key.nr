//! The signing key, at each RSA width the invoice proof takes.
//!
//! A key is named by `dkim_key_hash` over its own limbs, 9 for 1024 bits and 18 for 2048. Poseidon2
//! carries the input length in its IV, so a key of one width cannot share a registry entry with a
//! key of the other, even where the limbs agree.

mod stand_in;
mod tests;
mod vectors;

use crate::{dkim_key_hash, DOMAIN_MAX_LEN};
use poseidon::poseidon2::Poseidon2;
use zkemail::{dkim::RSAPubkey, KEY_LIMBS_1024, KEY_LIMBS_2048};

/// A key whose signature over the header has been checked. Only this crate builds one.
pub struct Signer {
    pub(crate) nullifier: Field,
}

pub trait SignerKey<let KEY_LIMBS: u32> {
    /// RSA over the header's SHA-256, then the signature's nullifier.
    fn verify_signer(self, header_hash: [u8; 32], signature: [Field; KEY_LIMBS]) -> Signer;

    /// `dkim_key_hash` at the key's own width.
    fn key_hash(self, signing_domain: BoundedVec<u8, DOMAIN_MAX_LEN>) -> Field;
}

impl SignerKey<KEY_LIMBS_1024> for RSAPubkey<KEY_LIMBS_1024> {
    fn verify_signer(self, header_hash: [u8; 32], signature: [Field; KEY_LIMBS_1024]) -> Signer {
        self.verify_signature_over(header_hash, signature);
        self.validate_in_range();
        Signer { nullifier: Poseidon2::hash(signature, KEY_LIMBS_1024) }
    }

    fn key_hash(self, signing_domain: BoundedVec<u8, DOMAIN_MAX_LEN>) -> Field {
        dkim_key_hash(signing_domain, self)
    }
}

impl SignerKey<KEY_LIMBS_2048> for RSAPubkey<KEY_LIMBS_2048> {
    fn verify_signer(self, header_hash: [u8; 32], signature: [Field; KEY_LIMBS_2048]) -> Signer {
        self.verify_signature_over(header_hash, signature);
        self.validate_in_range();
        Signer { nullifier: Poseidon2::hash(signature, KEY_LIMBS_2048) }
    }

    fn key_hash(self, signing_domain: BoundedVec<u8, DOMAIN_MAX_LEN>) -> Field {
        dkim_key_hash(signing_domain, self)
    }
}

/// A 1024- or 2048-bit key in 2048-bit slots, for a witness whose shape cannot depend on the key.
///
/// A 1024-bit key sits in the low limbs with the rest zero. The width is read off the modulus, not
/// chosen by the prover: no modulus that fits the low limbs can pass the 2048-bit padding check.
pub struct EitherKey {
    pub modulus: [Field; KEY_LIMBS_2048],
    pub redc: [Field; KEY_LIMBS_2048],
}

/// A key, a signature and the digest it signs.
struct Signed<Key, let KEY_LIMBS: u32> {
    key: Key,
    signature: [Field; KEY_LIMBS],
    digest: [u8; 32],
}

impl EitherKey {
    /// True for a 1024-bit key.
    pub fn is_narrow(self) -> bool {
        let mut narrow = true;
        for i in KEY_LIMBS_1024..KEY_LIMBS_2048 {
            narrow = narrow & (self.modulus[i] == 0);
        }
        narrow
    }

    fn narrow(self) -> RSAPubkey<KEY_LIMBS_1024> {
        RSAPubkey { modulus: low(self.modulus), redc: low(self.redc) }
    }

    fn wide(self) -> RSAPubkey<KEY_LIMBS_2048> {
        RSAPubkey { modulus: self.modulus, redc: self.redc }
    }
}

impl SignerKey<KEY_LIMBS_2048> for EitherKey {
    /// Both widths verify on every path, the one not in use over `stand_in`. Branching on the width
    /// instead would put both verifiers under a predicate, which costs several times a third.
    fn verify_signer(self, header_hash: [u8; 32], signature: [Field; KEY_LIMBS_2048]) -> Signer {
        let narrow = self.is_narrow();
        for i in KEY_LIMBS_1024..KEY_LIMBS_2048 {
            assert(!narrow | (self.redc[i] == 0), "1024-bit key carries a wide Barrett parameter");
            assert(!narrow | (signature[i] == 0), "1024-bit signature carries high limbs");
        }

        let short = if narrow {
            Signed { key: self.narrow(), signature: low(signature), digest: header_hash }
        } else {
            stand_in::KEY_1024
        };
        let long = if narrow {
            stand_in::KEY_2048
        } else {
            Signed { key: self.wide(), signature, digest: header_hash }
        };

        let short = short.key.verify_signer(short.digest, short.signature);
        let long = long.key.verify_signer(long.digest, long.signature);
        if narrow {
            short
        } else {
            long
        }
    }

    fn key_hash(self, signing_domain: BoundedVec<u8, DOMAIN_MAX_LEN>) -> Field {
        let short = self.narrow().key_hash(signing_domain);
        let long = self.wide().key_hash(signing_domain);
        if self.is_narrow() {
            short
        } else {
            long
        }
    }
}

fn low(limbs: [Field; KEY_LIMBS_2048]) -> [Field; KEY_LIMBS_1024] {
    let mut out: [Field; KEY_LIMBS_1024] = [0; KEY_LIMBS_1024];
    for i in 0..KEY_LIMBS_1024 {
        out[i] = limbs[i];
    }
    out
}
