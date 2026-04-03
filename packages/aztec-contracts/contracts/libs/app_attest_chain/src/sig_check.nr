/// P-384 ECDSA signature verification.
/// Vendored from zkpassport/circuits sig-check/ecdsa.

use bignum::fields::secp384r1Fq::Secp384r1_Fq;
use bignum::fields::secp384r1Fr::Secp384r1_Fr;
use bignum::BigNum;
use ecdsa::ecdsa::verify_secp384r1_ecdsa;

/// Verify a NIST P-384 ECDSA signature over a message hash.
pub fn verify_nist_p384<let HASH_BYTE_SIZE: u32>(
    pubkey_x: [u8; 48],
    pubkey_y: [u8; 48],
    signature_r: [u8; 48],
    signature_s: [u8; 48],
    msg_hash: [u8; HASH_BYTE_SIZE],
) -> bool {
    let pubkey_x_bignum: Secp384r1_Fq = Secp384r1_Fq::from_be_bytes(pubkey_x);
    let pubkey_y_bignum: Secp384r1_Fq = Secp384r1_Fq::from_be_bytes(pubkey_y);
    let signature_r_bignum: Secp384r1_Fr = Secp384r1_Fr::from_be_bytes(signature_r);
    let signature_s_bignum: Secp384r1_Fr = Secp384r1_Fr::from_be_bytes(signature_s);
    verify_secp384r1_ecdsa(
        pubkey_x_bignum,
        pubkey_y_bignum,
        msg_hash,
        (signature_r_bignum, signature_s_bignum),
    )
}
