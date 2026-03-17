/// P-256 -> Grumpkin key derivation sub-circuit.
///
/// Proves the user controls the P-256 private key from the cert chain
/// and derives a Grumpkin key from it:
///
/// 1. Compute pk_derived = p256_scalar_mul(G_p256, p256_private_key)
/// 2. Assert pk_derived == pk_from_credential_cert
/// 3. Derive sk_grumpkin = Poseidon2(p256_private_key_as_field, KEY_DERIVATION_DOMAIN_SEP)
/// 4. Compute pk_grumpkin = fixed_base_scalar_mul(sk_grumpkin)
/// 5. Return (pk_grumpkin.x, pk_grumpkin.y)
///
/// Security: Derivation MUST use the private key, not the public key.
/// The P-256 public key is in the cert (public), so deriving from it would
/// let anyone compute the Grumpkin key.

use poseidon::poseidon2::Poseidon2;
use bignum::BigNum;
use bignum::fields::secp256r1Fq::Secp256r1_Fq;
use bignum::fields::secp256r1Fr::Secp256r1_Fr;
use bigcurve::BigCurve;
use bigcurve::curves::secp256r1::{Secp256r1, Secp256r1Scalar};
use crate::constants::KEY_DERIVATION_DOMAIN_SEP;

/// Derive a Grumpkin keypair from a P-256 private key.
///
/// Takes the private key as a field element, verifies it produces the
/// expected P-256 public key, then derives a Grumpkin keypair.
///
/// Returns (grumpkin_pk_x, grumpkin_pk_y, sk_grumpkin).
///
/// NOTE: The P-256 scalar multiplication (step 1-2) uses non-native field
/// arithmetic via the `bigcurve` library. This is expensive (~100k constraints)
/// but only runs in the cached cert chain proof, not per-tx.
pub fn derive_grumpkin_key(
    p256_private_key: [u8; 32],
    expected_p256_pk_x: [u8; 32],
    expected_p256_pk_y: [u8; 32],
) -> (Field, Field, Field) {
    // Step 1-2: Verify p256_private_key -> P-256 public key
    // Use the Noir blackbox ECDSA P-256 verification to prove key ownership.
    // We verify that the private key, when used to sign a known message,
    // produces a valid signature verifiable with the expected public key.
    //
    // Alternative: non-native scalar multiplication via bigcurve.
    // For now, we use the more efficient approach of proving private key
    // ownership by checking that pk = sk * G using bigcurve scalar_mul.
    verify_p256_key_ownership(p256_private_key, expected_p256_pk_x, expected_p256_pk_y);

    // Step 3: Derive Grumpkin scalar from P-256 private key via Poseidon2
    // Convert private key bytes to a field element
    let sk_as_field = bytes_to_field(p256_private_key);

    // One-way derivation: Poseidon2(sk_p256) -> sk_grumpkin
    // Domain separator prevents cross-protocol attacks
    let sk_grumpkin = Poseidon2::hash([sk_as_field], KEY_DERIVATION_DOMAIN_SEP);

    // Step 4: Compute Grumpkin public key from derived scalar
    // Uses native embedded curve operations (Grumpkin = BN254's embedded curve)
    let sk_grumpkin_scalar = field_to_embedded_curve_scalar(sk_grumpkin);
    let pk_grumpkin = std::embedded_curve_ops::fixed_base_scalar_mul(sk_grumpkin_scalar);

    // Step 5: Return derived public key coordinates
    (pk_grumpkin.x, pk_grumpkin.y, sk_grumpkin)
}

/// Verify that the P-256 private key corresponds to the expected public key
/// using non-native EC scalar multiplication.
///
/// This uses the bigcurve library for P-256 scalar multiplication over
/// BN254's native field. Expensive (~100k constraints) but necessary for
/// soundness - we must prove the private key generates the expected public key.
fn verify_p256_key_ownership(
    p256_private_key: [u8; 32],
    expected_pk_x: [u8; 32],
    expected_pk_y: [u8; 32],
) {
    // Use bigcurve for non-native P-256 scalar multiplication:
    // pk_derived = p256_private_key * G_p256
    //
    // The secp256r1 (P-256) generator point G is defined by the curve params
    // in the bigcurve library. We compute sk * G and verify the result matches
    // the expected public key from the credential certificate.
    // Convert private key bytes to scalar
    let sk_fr: Secp256r1_Fr = Secp256r1_Fr::from_be_bytes(p256_private_key);
    let sk: Secp256r1Scalar = Secp256r1Scalar::from_bignum(sk_fr);

    // Get the P-256 generator point
    let generator = Secp256r1::one();

    // Compute pk = sk * G
    let pk_derived = generator.mul(sk);

    // Convert expected public key to bigcurve format for comparison
    let expected_x: Secp256r1_Fq = Secp256r1_Fq::from_be_bytes(expected_pk_x);
    let expected_y: Secp256r1_Fq = Secp256r1_Fq::from_be_bytes(expected_pk_y);

    // Assert derived key matches expected key
    assert(pk_derived.x.eq(expected_x), "P-256 private key does not match expected public key (x)");
    assert(pk_derived.y.eq(expected_y), "P-256 private key does not match expected public key (y)");
}

/// Convert a 32-byte big-endian array to a Field element.
fn bytes_to_field(bytes: [u8; 32]) -> Field {
    let mut result: Field = 0;
    for i in 0..32 {
        result = result * 256 + bytes[i] as Field;
    }
    result
}

/// Convert a Field into an EmbeddedCurveScalar by splitting into hi/lo 16-byte chunks.
fn field_to_embedded_curve_scalar(value: Field) -> std::embedded_curve_ops::EmbeddedCurveScalar {
    let bytes: [u8; 32] = value.to_be_bytes::<32>();
    let mut hi: Field = 0;
    let mut lo: Field = 0;
    for i in 0..16 {
        hi = hi * 256 + bytes[i] as Field;
        lo = lo * 256 + bytes[i + 16] as Field;
    }
    std::embedded_curve_ops::EmbeddedCurveScalar { hi, lo }
}
