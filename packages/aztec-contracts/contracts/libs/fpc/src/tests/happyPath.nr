use crate::verify_app_attest_approval;
use crate::tests::utils::{
    setup_app_attest_valid,
    setup_app_attest_valid_mid_index,
    setup_app_attest_index_at_limit,
    setup_app_attest_index_over_limit,
    setup_app_attest_wrong_key,
    setup_app_attest_tampered_date,
    setup_app_attest_tampered_index,
};

fn make_pub_key(x: [u8; 32], y: [u8; 32]) -> std::embedded_curve_ops::EmbeddedCurvePoint {
    std::embedded_curve_ops::EmbeddedCurvePoint { x: bytes_to_field(x), y: bytes_to_field(y), is_infinite: false }
}

fn bytes_to_field(bytes: [u8; 32]) -> Field {
    let mut result: Field = 0;
    for i in 0..32 {
        result = result * 256 + bytes[i] as Field;
    }
    result
}

#[test]
fn test_valid_approval() {
    let input = setup_app_attest_valid();
    let pub_key = make_pub_key(input.backend_pub_key_x, input.backend_pub_key_y);
<<<<<<< HEAD
    verify_app_attest_approval(pub_key, input.signature, input.date, input.tx_index, bytes_to_field(input.user_id_hash), bytes_to_field(input.tpk_m_hash), 0xa5ab8191);
=======
    verify_app_attest_approval(pub_key, input.signature, input.valid_until, input.tx_index, bytes_to_field(input.user_id_hash), bytes_to_field(input.tpk_m_hash), 0xa5ab8191);
>>>>>>> pr/wire-ui
}

#[test]
fn test_valid_mid_index() {
    let input = setup_app_attest_valid_mid_index();
    let pub_key = make_pub_key(input.backend_pub_key_x, input.backend_pub_key_y);
<<<<<<< HEAD
    verify_app_attest_approval(pub_key, input.signature, input.date, input.tx_index, bytes_to_field(input.user_id_hash), bytes_to_field(input.tpk_m_hash), 0xa5ab8191);
=======
    verify_app_attest_approval(pub_key, input.signature, input.valid_until, input.tx_index, bytes_to_field(input.user_id_hash), bytes_to_field(input.tpk_m_hash), 0xa5ab8191);
>>>>>>> pr/wire-ui
}

#[test]
fn test_index_at_limit() {
    let input = setup_app_attest_index_at_limit();
    let pub_key = make_pub_key(input.backend_pub_key_x, input.backend_pub_key_y);
<<<<<<< HEAD
    verify_app_attest_approval(pub_key, input.signature, input.date, input.tx_index, bytes_to_field(input.user_id_hash), bytes_to_field(input.tpk_m_hash), 0xa5ab8191);
=======
    verify_app_attest_approval(pub_key, input.signature, input.valid_until, input.tx_index, bytes_to_field(input.user_id_hash), bytes_to_field(input.tpk_m_hash), 0xa5ab8191);
>>>>>>> pr/wire-ui
}

#[test(should_fail_with = "tx_index exceeds daily limit")]
fn test_index_over_limit() {
    let input = setup_app_attest_index_over_limit();
    let pub_key = make_pub_key(input.backend_pub_key_x, input.backend_pub_key_y);
<<<<<<< HEAD
    verify_app_attest_approval(pub_key, input.signature, input.date, input.tx_index, bytes_to_field(input.user_id_hash), bytes_to_field(input.tpk_m_hash), 0xa5ab8191);
=======
    verify_app_attest_approval(pub_key, input.signature, input.valid_until, input.tx_index, bytes_to_field(input.user_id_hash), bytes_to_field(input.tpk_m_hash), 0xa5ab8191);
>>>>>>> pr/wire-ui
}

#[test(should_fail)]
fn test_wrong_key() {
    let input = setup_app_attest_wrong_key();
    let pub_key = make_pub_key(input.backend_pub_key_x, input.backend_pub_key_y);
<<<<<<< HEAD
    verify_app_attest_approval(pub_key, input.signature, input.date, input.tx_index, bytes_to_field(input.user_id_hash), bytes_to_field(input.tpk_m_hash), 0xa5ab8191);
=======
    verify_app_attest_approval(pub_key, input.signature, input.valid_until, input.tx_index, bytes_to_field(input.user_id_hash), bytes_to_field(input.tpk_m_hash), 0xa5ab8191);
>>>>>>> pr/wire-ui
}

#[test(should_fail)]
fn test_tampered_date() {
    let input = setup_app_attest_tampered_date();
    let pub_key = make_pub_key(input.backend_pub_key_x, input.backend_pub_key_y);
<<<<<<< HEAD
    verify_app_attest_approval(pub_key, input.signature, input.date, input.tx_index, bytes_to_field(input.user_id_hash), bytes_to_field(input.tpk_m_hash), 0xa5ab8191);
=======
    verify_app_attest_approval(pub_key, input.signature, input.valid_until, input.tx_index, bytes_to_field(input.user_id_hash), bytes_to_field(input.tpk_m_hash), 0xa5ab8191);
>>>>>>> pr/wire-ui
}

#[test(should_fail)]
fn test_tampered_index() {
    let input = setup_app_attest_tampered_index();
    let pub_key = make_pub_key(input.backend_pub_key_x, input.backend_pub_key_y);
<<<<<<< HEAD
    verify_app_attest_approval(pub_key, input.signature, input.date, input.tx_index, bytes_to_field(input.user_id_hash), bytes_to_field(input.tpk_m_hash), 0xa5ab8191);
=======
    verify_app_attest_approval(pub_key, input.signature, input.valid_until, input.tx_index, bytes_to_field(input.user_id_hash), bytes_to_field(input.tpk_m_hash), 0xa5ab8191);
>>>>>>> pr/wire-ui
}
