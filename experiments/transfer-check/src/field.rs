//! BN254 field and Grumpkin curve helpers.

use ark_ec::AffineRepr;
use ark_ff::{BigInteger, Field, PrimeField};

/// BN254 scalar field, which is the Grumpkin base field.
pub type Fr = ark_bn254::Fr;
/// Grumpkin scalar field.
pub type GScalar = ark_grumpkin::Fr;
pub type Point = ark_grumpkin::Affine;

pub fn fr_hex(s: &str) -> Fr {
    Fr::from_be_bytes_mod_order(&hex_bytes(s))
}

pub fn scalar_hex(s: &str) -> GScalar {
    GScalar::from_be_bytes_mod_order(&hex_bytes(s))
}

fn hex_bytes(s: &str) -> Vec<u8> {
    hex::decode(s.trim_start_matches("0x")).expect("hex")
}

pub fn fr_be(x: &Fr) -> [u8; 32] {
    x.into_bigint().to_bytes_be().try_into().unwrap()
}

pub fn fr_to_hex(x: &Fr) -> String {
    format!("0x{}", hex::encode(fr_be(x)))
}

/// A field as a Grumpkin scalar. Grumpkin's scalar field is larger, so no value wraps.
pub fn fr_to_scalar(x: &Fr) -> GScalar {
    GScalar::from_be_bytes_mod_order(&fr_be(x))
}

/// aztec-nr `point_from_x_coord_and_sign(x, true)`: y <= (p-1)/2.
pub fn point_from_x_positive(x: Fr) -> Option<Point> {
    let mut y = (x * x * x - Fr::from(17u64)).sqrt()?;
    if y.into_bigint() > Fr::MODULUS_MINUS_ONE_DIV_TWO {
        y = -y;
    }
    let p = Point::new_unchecked(x, y);
    p.is_on_curve().then_some(p)
}

pub fn xy(p: &Point) -> (Fr, Fr) {
    p.xy().expect("point at infinity")
}
