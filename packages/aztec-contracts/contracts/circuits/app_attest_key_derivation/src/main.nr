/// Sub-circuit 2: P-256 -> Grumpkin key derivation (Steps 5-7).
///
/// Verifies the P-256 public key exists in the credential TBS, then
/// derives a Grumpkin keypair from the P-256 private key + public key
/// via Poseidon2 hash.
///
/// No P-256 signature verification needed - the Grumpkin key is bound
/// to both sk and pk through the hash, and the cert chain separately
/// proves the pk is Apple-attested.

use app_attest_chain_lib::{
    constants::CREDENTIAL_TBS_MAX_LEN,
    tbs_pubkey::verify_ecdsa_pubkey_in_tbs,
    key_derivation::derive_grumpkin_key,
};

fn main(
    credential_tbs: [u8; CREDENTIAL_TBS_MAX_LEN],
    credential_pk_x: [u8; 32],
    credential_pk_y: [u8; 32],
    p256_private_key: [u8; 32],
) -> pub (Field, Field) {
    // Step 5: Verify P-256 public key is in the credential TBS
    verify_ecdsa_pubkey_in_tbs(credential_pk_x, credential_pk_y, credential_tbs);

    // Step 6-7: Derive Grumpkin key from P-256 key pair
    let (grumpkin_pk_x, grumpkin_pk_y, _sk_grumpkin) = derive_grumpkin_key(
        p256_private_key,
        credential_pk_x,
        credential_pk_y,
    );

    (grumpkin_pk_x, grumpkin_pk_y)
}
