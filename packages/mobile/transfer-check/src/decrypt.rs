//! aztec-nr `AES128` message decryption (`messages/encryption/aes128.nr`).
//!
//! A private log is `[siloed tag, eph_pk.x, 14 masked fields]`. The fields unmask to bytes that
//! hold an AES-128-CBC header, which gives the body length, then the body.

use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use ark_ec::CurveGroup;
use ark_ff::{Field, PrimeField};

use crate::field::{fr_be, point_from_x_positive, xy, Fr, GScalar, Point};
use crate::poseidon2::hash_with_sep;

const DOM_SEP_APP_SILOED_ECDH_SHARED_SECRET: u64 = 1707851664;
const DOM_SEP_ECDH_SUBKEY: u64 = 4277646631;
const DOM_SEP_ECDH_FIELD_MASK: u64 = 190532684;
const HEADER_CIPHERTEXT_BYTES: usize = 16;

type Aes128CbcDec = cbc::Decryptor<aes::Aes128>;

/// `s_app = h(APP_SILOED_ECDH_SHARED_SECRET, S.x, S.y, app)`, with `S = address_secret * eph_pk`.
pub fn app_siloed_secret(address_secret: GScalar, eph_pk: Point, app: Fr) -> Option<Fr> {
    let (x, y) = xy(&(eph_pk * address_secret).into_affine())?;
    Some(hash_with_sep(&[x, y, app], DOM_SEP_APP_SILOED_ECDH_SHARED_SECRET))
}

/// Decrypts a log for `app`. `ciphertext` is the log without its tag. Returns the plaintext fields.
pub fn message(ciphertext: &[Fr], address_secret: GScalar, app: Fr) -> Option<Vec<Fr>> {
    let eph_pk = point_from_x_positive(*ciphertext.first()?)?;
    let s_app = app_siloed_secret(address_secret, eph_pk, app)?;
    let bytes = unmask(&ciphertext[1..], s_app);
    let [(body_key, body_iv), (header_key, header_iv)] = aes_pairs(s_app);
    let header = aes_decrypt(bytes.get(..HEADER_CIPHERTEXT_BYTES)?, &header_key, &header_iv)?;
    let len = ((*header.first()? as usize) << 8) | *header.get(1)? as usize;
    let body = bytes.get(HEADER_CIPHERTEXT_BYTES..HEADER_CIPHERTEXT_BYTES + len)?;
    let plaintext = aes_decrypt(body, &body_key, &body_iv)?;
    if plaintext.len() % 32 != 0 {
        return None;
    }
    plaintext
        .chunks(32)
        .map(|c| {
            let f = Fr::from_be_bytes_mod_order(c);
            (fr_be(&f) == c).then_some(f) // rejects values >= p, like try_decode_fields_from_bytes
        })
        .collect()
}

/// Field `i` minus `h(ECDH_FIELD_MASK + i, s_app)`, as its low 31 bytes. A value that does not
/// fit 248 bits is not ciphertext, so it becomes zero.
fn unmask(masked: &[Fr], s_app: Fr) -> Vec<u8> {
    let limit = Fr::from(2u64).pow([248]).into_bigint();
    let mut bytes = Vec::with_capacity(31 * masked.len());
    for (i, field) in masked.iter().enumerate() {
        let v = *field - hash_with_sep(&[s_app], DOM_SEP_ECDH_FIELD_MASK + i as u64);
        let v = if v.into_bigint() < limit {
            v
        } else {
            Fr::from(0u64)
        };
        bytes.extend_from_slice(&fr_be(&v)[1..]);
    }
    bytes
}

/// aztec-nr `derive_aes_symmetric_key_and_iv_from_shared_secret::<2>`: [(body key, iv), (header
/// key, iv)], each the low 16 bytes of a subkey, reversed.
fn aes_pairs(s_app: Fr) -> [([u8; 16], [u8; 16]); 2] {
    let subkey = |n: u64| fr_be(&hash_with_sep(&[s_app], DOM_SEP_ECDH_SUBKEY + n));
    let mut out = [([0u8; 16], [0u8; 16]); 2];
    for (k, pair) in out.iter_mut().enumerate() {
        let (r1, r2) = (subkey(2 * k as u64), subkey(2 * k as u64 + 1));
        for i in 0..16 {
            pair.0[i] = r1[31 - i];
            pair.1[i] = r2[31 - i];
        }
    }
    out
}

fn aes_decrypt(ct: &[u8], key: &[u8; 16], iv: &[u8; 16]) -> Option<Vec<u8>> {
    let mut buf = ct.to_vec();
    let n = Aes128CbcDec::new(key.into(), iv.into())
        .decrypt_padded_mut::<Pkcs7>(&mut buf)
        .ok()?
        .len();
    buf.truncate(n);
    Some(buf)
}

#[cfg(test)]
pub(crate) fn encrypt_for_test(
    plaintext: &[Fr],
    address_secret: GScalar,
    eph_pk: Point,
    app: Fr,
) -> Vec<Fr> {
    use aes::cipher::BlockEncryptMut;
    type Aes128CbcEnc = cbc::Encryptor<aes::Aes128>;

    let encrypt_buf = |plain: &[u8], key: &[u8; 16], iv: &[u8; 16]| -> Vec<u8> {
        let mut buf = vec![0u8; (plain.len() / 16 + 1) * 16];
        buf[..plain.len()].copy_from_slice(plain);
        Aes128CbcEnc::new(key.into(), iv.into())
            .encrypt_padded_mut::<Pkcs7>(&mut buf, plain.len())
            .expect("pkcs7 encrypt")
            .to_vec()
    };

    let s_app = app_siloed_secret(address_secret, eph_pk, app).expect("shared secret");
    let [(body_key, body_iv), (header_key, header_iv)] = aes_pairs(s_app);
    let body_plain: Vec<u8> = plaintext.iter().flat_map(fr_be).collect();
    let body_ct = encrypt_buf(&body_plain, &body_key, &body_iv);
    let len = body_ct.len() as u16;
    let header_ct = encrypt_buf(&len.to_be_bytes(), &header_key, &header_iv);
    let mut bytes = Vec::with_capacity(header_ct.len() + body_ct.len());
    bytes.extend_from_slice(&header_ct);
    bytes.extend_from_slice(&body_ct);
    while bytes.len() % 31 != 0 {
        bytes.push(0);
    }
    let mut out = Vec::with_capacity(1 + bytes.len() / 31);
    out.push(eph_pk.x);
    for (i, chunk) in bytes.chunks(31).enumerate() {
        let mut be = [0u8; 32];
        be[1..].copy_from_slice(chunk);
        let mask = hash_with_sep(&[s_app], DOM_SEP_ECDH_FIELD_MASK + i as u64);
        out.push(Fr::from_be_bytes_mod_order(&be) + mask);
    }
    out
}

#[cfg(test)]
mod tests {
    use crate::field::{fr_hex, fr_to_hex, fr_to_scalar, Fr, Point};
    use ark_ec::CurveGroup;
    use ark_ff::Field;

    /// aztec-nr keys/ecdh_shared_secret.nr `test_consistency_with_typescript`.
    #[test]
    fn ecdh_matches_aztec_nr_vector() {
        let lo = fr_hex("0x649e7ca01d9de27b21624098b897babd");
        let hi = fr_hex("0x23b3127c127b1f29a7adff5cccf8fb06");
        let scalar = fr_to_scalar(&(hi * Fr::from(2u64).pow([128]) + lo));
        let point = Point::new(
            fr_hex("0x2688431c705a5ff3e6c6f2573c9e3ba1c1026d2251d0dbbf2d810aa53fd1d186"),
            fr_hex("0x1e96887b117afca01c00468264f4f80b5bb16d94c1808a448595f115556e5c8e"),
        );
        let s = (point * scalar).into_affine();
        assert_eq!(
            fr_to_hex(&s.x),
            "0x15d55a5b3b2caa6a6207f313f05c5113deba5da9927d6421bcaa164822b911bc"
        );
        assert_eq!(
            fr_to_hex(&s.y),
            "0x0974c3d0825031ae933243d653ebb1a0b08b90ee7f228f94c5c74739ea3c871e"
        );
    }
}
