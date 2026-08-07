//! User-side SIPA resolution circuit.
//!
//! The recipient's mirror of oxide's `resolver_circuit`: same statement shape and public-input
//! layout, but the witness is the USER's K1 private key instead of the resolver's. ECDH
//! bilinearity makes the shared secret identical — `user_pub · (resolver_priv · k)` equals
//! `resolver_pub · (user_priv · k)` — so a recipient can prove a resolution for their own L2
//! address with no resolver involvement, and the recovery address stays bound to the key the
//! recipient actually controls. Verified recursively by ClaimFPC's `broadcast_sipa_with_proof`.

mod helpers;

use aztec::protocol::{address::{AztecAddress, EthAddress}, hash::sha256_to_field};
use bigcurve::{BigCurve, curves::secp256k1::{Secp256k1, Secp256k1Scalar}};
use bignum::Secp256k1_Fr;
use oxide_lib::recipient_commitment::compute_recipient_commitment;

use crate::helpers::{
    field_digest_to_scalar, fields_to_be_bytes, K1Point, K1Scalar, point_to_be_bytes,
    secp256k1_point_to_eth_address,
};
use oxide_lib::constants::{DOM_SEP__STEALTH_K, MAX_NONCE};

struct ResolutionPublicInputs {
    recipient_hash: Field,
    recovery_address: EthAddress,
    user_public_key: K1Point,
    user_l2_address: AztecAddress,
    resolver_public_key: K1Point,
    day: u32,
}

fn validate_input(
    user_public_key: Secp256k1,
    user_private_key: Secp256k1Scalar,
    resolver_public_key: Secp256k1,
    nonce: u32,
) {
    user_public_key.validate_on_curve();
    resolver_public_key.validate_on_curve();

    assert(nonce < MAX_NONCE, "nonce out of range");

    // The witness must be the discrete log of `user_public_key` — the role swap vs the
    // resolver-side circuit.
    let derived_user_pk = Secp256k1::one().mul(user_private_key);
    assert(derived_user_pk.eq(user_public_key), "user pk mismatch");
}

/// k = hash(DOM_SEP || day || nonce), folded into the K1 scalar field.
/// shared_point = resolver_public_key * (user_private_key * k)
/// shared_secret = hash(shared_point.x || shared_point.y)
fn compute_shared_secret(
    day: u32,
    nonce: u32,
    resolver_public_key: Secp256k1,
    user_private_key: Secp256k1Scalar,
) -> Field {
    let k = field_digest_to_scalar(sha256_to_field(fields_to_be_bytes([
        DOM_SEP__STEALTH_K,
        day as Field,
        nonce as Field,
    ])));
    let user_priv_fr: Secp256k1_Fr = user_private_key.into_bignum();
    let k_fr: Secp256k1_Fr = k.into_bignum();
    let combined_scalar = Secp256k1Scalar::from_bignum(user_priv_fr * k_fr);
    let shared_point = resolver_public_key.mul(combined_scalar);
    sha256_to_field(point_to_be_bytes(shared_point))
}

fn resolve(
    day: u32,
    user_public_key: Secp256k1,
    resolver_public_key: Secp256k1,
    user_l2_address: AztecAddress,
    user_private_key: Secp256k1Scalar,
    nonce: u32,
) -> (Field, EthAddress) {
    validate_input(
        user_public_key,
        user_private_key,
        resolver_public_key,
        nonce,
    );

    let shared_secret_as_field =
        compute_shared_secret(day, nonce, resolver_public_key, user_private_key);
    let shared_secret_as_scalar = field_digest_to_scalar(shared_secret_as_field);

    let recipient_hash = compute_recipient_commitment(shared_secret_as_field, user_l2_address);

    // recovery_address = eth_address(user_public_key + G * shared_secret) — same formula as the
    // resolver-side circuit; here the base point is the proven witness key, so only this
    // recipient can compute the matching private key.
    let recovery_point = Secp256k1::evaluate_linear_expression(
        [Secp256k1::one()],
        [shared_secret_as_scalar],
        [user_public_key],
    );
    let recovery_address = secp256k1_point_to_eth_address(recovery_point);

    (recipient_hash, recovery_address)
}

/// Proves the recipient's own commitment to a SIPA contract.
fn main(
    day: u32,
    user_public_key: K1Point,
    resolver_public_key: K1Point,
    user_l2_address: AztecAddress,
    user_private_key: K1Scalar,
    nonce: u32,
) -> pub ResolutionPublicInputs {
    let (recipient_hash, recovery_address) = resolve(
        day,
        user_public_key.to_secp256k1(),
        resolver_public_key.to_secp256k1(),
        user_l2_address,
        user_private_key.to_scalar(),
        nonce,
    );

    // Echo the inputs alongside the derived values so the full public-inputs vector is this struct.
    ResolutionPublicInputs {
        recipient_hash,
        recovery_address,
        user_public_key,
        user_l2_address,
        resolver_public_key,
        day,
    }
}

mod test {
    use crate::{helpers::{K1Point, K1Scalar}, main, MAX_NONCE, ResolutionPublicInputs};
    use aztec::protocol::address::{AztecAddress, EthAddress};
    use aztec::protocol::traits::{FromField, ToField};

    // The vendored resolver_circuit fixture with roles mirrored: our user private key is that
    // fixture's resolver scalar, our resolver public key is that fixture's user point. ECDH
    // symmetry means the recipient_hash MUST equal the resolver-side fixture's — pinning the
    // role swap itself. The recovery address differs (it follows the witness key).
    // Generated by the sdk's sipaStealth.ts mirror (itself pinned to the vendor fixture).
    struct Fixture {
        recipient_hash: [u8; 32],
        recovery_address: EthAddress,
        day: u32,
        user_public_key: K1Point,
        resolver_public_key: K1Point,
        user_l2_address: AztecAddress,
        user_private_key: K1Scalar,
        nonce: u32,
    }

    impl Fixture {
        fn run(self) -> ResolutionPublicInputs {
            main(
                self.day,
                self.user_public_key,
                self.resolver_public_key,
                self.user_l2_address,
                self.user_private_key,
                self.nonce,
            )
        }
    }

    fn valid() -> Fixture {
        Fixture {
            // Same bytes as the resolver-side circuit's fixture — the symmetry pin.
            recipient_hash: [
                45, 43, 133, 17, 127, 183, 185, 193, 140, 36, 247, 77, 150, 74, 149, 32, 112, 220,
                131, 113, 52, 105, 192, 73, 60, 138, 193, 188, 190, 208, 225, 113,
            ],
            recovery_address: EthAddress::from_field(0x96ae93cef40b00ecf60f691f71a2834a3468ec80),
            day: 20000,
            user_public_key: K1Point {
                xhi: 0xbb50e2d89a4ed70663d080659fe0ad4b,
                xlo: 0x9bc3e06c17a227433966cb59ceee020d,
                yhi: 0xecddbf6e00192011648d13b1c00af770,
                ylo: 0xc0c1bb609d4d3a5c98a43772e0e18ef4,
            },
            resolver_public_key: K1Point {
                xhi: 0x88e2ddeb04657dbd0edadf9c1f98da3b,
                xlo: 0x3895faa1f00527934dd35d17542ffe9b,
                yhi: 0x1e7640d7737e24e36d208effb77e86af,
                ylo: 0xfe670a9a497aa7fb52bf4e687a17fff4,
            },
            user_l2_address: AztecAddress::from_field(
                0x0ead00000000000000000000000000000000000000000000000000000000bee0,
            ),
            user_private_key: K1Scalar {
                scalar_hi: 0x1234567890abcdef1234567890abcdef,
                scalar_lo: 0x1234567890abcdef1234567890abcdef,
            },
            nonce: 42,
        }
    }

    #[test]
    fn generated_valid_resolution() {
        let f = valid();
        let resolution = f.run();
        assert_eq(resolution.recipient_hash.to_be_bytes::<32>(), f.recipient_hash);
        assert_eq(resolution.recovery_address.to_field(), f.recovery_address.to_field());
    }

    #[test(should_fail_with = "nonce out of range")]
    fn nonce_at_max_is_rejected() {
        let mut f = valid();
        f.nonce = MAX_NONCE;
        let _ = f.run();
    }

    #[test(should_fail_with = "user pk mismatch")]
    fn user_public_key_must_match_private_key() {
        let mut f = valid();
        // A valid on-curve point, but not G * user_private_key.
        f.user_public_key = f.resolver_public_key;
        let _ = f.run();
    }
}
