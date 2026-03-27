/// P-256 -> Grumpkin key derivation sub-circuit.
///
/// Derives a Grumpkin keypair from a P-256 private key + public key:
///
/// 1. sk_grumpkin = Poseidon2([sk_field, pk_x_field, pk_y_field, DOMAIN_SEP], 4)
/// 2. pk_grumpkin = fixed_base_scalar_mul(sk_grumpkin)
/// 3. Return (pk_grumpkin.x, pk_grumpkin.y, sk_grumpkin)
///
/// Security: The Grumpkin key is bound to BOTH the private key and the
/// Apple-attested public key. The cert chain proof separately verifies
/// the public key is in the credential certificate signed by Apple.
/// A prover must know the real private key to derive a Grumpkin key
/// that commits to the attested public key.

use poseidon::poseidon2::Poseidon2;
use crate::constants::KEY_DERIVATION_DOMAIN_SEP;

/// Derive a Grumpkin keypair from a P-256 private key and its public key.
///
/// The public key coordinates are included in the Poseidon2 hash to bind
/// the derived Grumpkin key to the Apple-attested P-256 key pair.
///
/// Returns (grumpkin_pk_x, grumpkin_pk_y, sk_grumpkin).
pub fn derive_grumpkin_key(
    p256_private_key: [u8; 32],
    expected_p256_pk_x: [u8; 32],
    expected_p256_pk_y: [u8; 32],
) -> (Field, Field, Field) {
    // Convert key material to field elements
    let sk_field = bytes_to_field(p256_private_key);
    let pk_x_field = bytes_to_field(expected_p256_pk_x);
    let pk_y_field = bytes_to_field(expected_p256_pk_y);

    // Derive Grumpkin scalar: Poseidon2([sk, pk_x, pk_y, domain_sep], 4)
    // Binding both sk and pk ensures the Grumpkin key is tied to the
    // specific Apple-attested device key pair.
    let sk_grumpkin = Poseidon2::hash(
        [sk_field, pk_x_field, pk_y_field, KEY_DERIVATION_DOMAIN_SEP as Field],
        4,
    );

    // Compute Grumpkin public key from derived scalar
    let sk_grumpkin_scalar = field_to_embedded_curve_scalar(sk_grumpkin);
    let pk_grumpkin = std::embedded_curve_ops::fixed_base_scalar_mul(sk_grumpkin_scalar);

    (pk_grumpkin.x, pk_grumpkin.y, sk_grumpkin)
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
