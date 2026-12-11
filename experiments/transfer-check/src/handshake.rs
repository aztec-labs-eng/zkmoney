//! Non-interactive handshakes from the standard handshake registry.
//!
//! A sender's first message to a recipient registers an ephemeral key and announces it in a
//! registry log. From that key the recipient derives the tagging secret of the sender's messages.

use ark_ec::CurveGroup;

use crate::decrypt;
use crate::field::{fr_hex, fr_to_scalar, point_from_x_positive, xy, Fr, GScalar};
use crate::poseidon2::hash_with_sep;

const DOM_SEP_HANDSHAKE_FORGERY_PROTECTION: u64 = 2291983127;

/// aztec-nr `STANDARD_HANDSHAKE_REGISTRY_ADDRESS`.
pub fn registry() -> Fr {
    fr_hex("0x20dfae8b5be70f13680b37dd346752517db43ebfc02bd5686fc11b3c5cba32b9")
}

/// The tagging secret `app` uses for the sender of an announcement, or `None` when the log is
/// not an announcement to this recipient.
pub fn tag_secret(
    announcement: &[Fr],
    address_secret: GScalar,
    recipient: Fr,
    app: Fr,
) -> Option<Fr> {
    // The announcement's plaintext is one field: the sender's ephemeral key's x.
    let eph_x = *decrypt::message(announcement, address_secret, registry())?.first()?;
    let eph_pk = point_from_x_positive(eph_x)?;
    // aztec-nr `forgery_protected_eph_pk`: k * eph_pk, with k bound to the key and the recipient.
    let (ex, ey) = xy(&eph_pk);
    let (rx, ry) = xy(&point_from_x_positive(recipient)?);
    let k = hash_with_sep(&[ex, ey, rx, ry], DOM_SEP_HANDSHAKE_FORGERY_PROTECTION);
    let protected = (eph_pk * fr_to_scalar(&k)).into_affine();
    Some(decrypt::app_siloed_secret(address_secret, protected, app))
}
