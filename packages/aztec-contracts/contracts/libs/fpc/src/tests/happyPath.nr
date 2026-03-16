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
    // Convert [u8; 32] to Field (big-endian)
    let mut x_field: Field = 0;
    for i in 0..32 {
        x_field = x_field * 256 + x[i] as Field;
    }
    let mut y_field: Field = 0;
    for i in 0..32 {
        y_field = y_field * 256 + y[i] as Field;
    }
    std::embedded_curve_ops::EmbeddedCurvePoint { x: x_field, y: y_field, is_infinite: false }
}

#[test]
fn test_valid_approval() {
    let input = setup_app_attest_valid();
    let pub_key = make_pub_key(input.backend_pub_key_x, input.backend_pub_key_y);
    verify_app_attest_approval(pub_key, input.signature, input.valid_until, input.tx_index, input.user_id_hash, input.tpk_m_hash, 421);
}

#[test]
fn test_valid_mid_index() {
    let input = setup_app_attest_valid_mid_index();
    let pub_key = make_pub_key(input.backend_pub_key_x, input.backend_pub_key_y);
    verify_app_attest_approval(pub_key, input.signature, input.valid_until, input.tx_index, input.user_id_hash, input.tpk_m_hash, 421);
}

#[test]
fn test_index_at_limit() {
    let input = setup_app_attest_index_at_limit();
    let pub_key = make_pub_key(input.backend_pub_key_x, input.backend_pub_key_y);
    verify_app_attest_approval(pub_key, input.signature, input.valid_until, input.tx_index, input.user_id_hash, input.tpk_m_hash, 421);
}

#[test(should_fail_with = "tx_index exceeds daily limit")]
fn test_index_over_limit() {
    let input = setup_app_attest_index_over_limit();
    let pub_key = make_pub_key(input.backend_pub_key_x, input.backend_pub_key_y);
    verify_app_attest_approval(pub_key, input.signature, input.valid_until, input.tx_index, input.user_id_hash, input.tpk_m_hash, 421);
}

#[test(should_fail_with = "invalid backend signature")]
fn test_wrong_key() {
    let input = setup_app_attest_wrong_key();
    let pub_key = make_pub_key(input.backend_pub_key_x, input.backend_pub_key_y);
    verify_app_attest_approval(pub_key, input.signature, input.valid_until, input.tx_index, input.user_id_hash, input.tpk_m_hash, 421);
}

#[test(should_fail_with = "invalid backend signature")]
fn test_tampered_date() {
    let input = setup_app_attest_tampered_date();
    let pub_key = make_pub_key(input.backend_pub_key_x, input.backend_pub_key_y);
    verify_app_attest_approval(pub_key, input.signature, input.valid_until, input.tx_index, input.user_id_hash, input.tpk_m_hash, 421);
}

#[test(should_fail_with = "invalid backend signature")]
fn test_tampered_index() {
    let input = setup_app_attest_tampered_index();
    let pub_key = make_pub_key(input.backend_pub_key_x, input.backend_pub_key_y);
    verify_app_attest_approval(pub_key, input.signature, input.valid_until, input.tx_index, input.user_id_hash, input.tpk_m_hash, 421);
}
