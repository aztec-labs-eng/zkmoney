use aztec::protocol::address::AztecAddress;
use aztec::protocol::traits::FromField;
use jwt::verifyJwt::{JWTInput, verify_jwt};

// Mirror app_attest_chain's pattern: no `pub` inputs, only `pub` outputs.
// Mixing `pub` inputs with `pub` outputs misaligns bb's public-input decoder
// when the proof is later recursively verified.
//
// `caller` is bound to the JWT internally by the nonce check inside
// verify_jwt, and re-exposed as the first public output so the on-chain
// verifier can assert `msg_sender() == caller`.
//
// Public-output layout (must match the on-chain verify_proof_with_type call):
//   [caller, email_hash, pre_email_hash, aud_hash, iat_as_field, jwk_id]
fn main(
    jwt: JWTInput,
    caller: Field,
) -> pub (Field, Field, Field, Field, Field, Field) {
    let claims = verify_jwt(jwt, AztecAddress::from_field(caller));
    (
        caller,
        claims.email_hash,
        claims.pre_email_hash,
        claims.aud_hash,
        claims.iat as Field,
        claims.jwk_id,
    )
}
