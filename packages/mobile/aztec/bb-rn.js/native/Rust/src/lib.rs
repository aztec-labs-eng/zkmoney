//! BBRN (Barretenberg React Native)
//! 
//! Rust bindings for Barretenberg cryptographic library, exposed via C ABI for JSI.
//! This crate provides zero-copy access to Barretenberg functions from React Native
//! using JSI (JavaScript Interface) with direct C function calls.
//! 
//! Architecture:
//! ```
//! JavaScript (React Native)
//!     ↓ JSI (zero-copy ArrayBuffers)
//! Objective-C++ (BBRN.mm)
//!     ↓ C ABI (bbrn.h - extern "C" functions)
//! Rust (libbbrn.a - this crate)
//!     ↓ FFI
//! C++ Barretenberg
//! ```

use std::os::raw::c_uchar;
use std::slice;

use bb_rs::barretenberg_api::{
    acir::{
        acir_vk_as_fields_mega_honk,
        acir_prove_aztec_client,
        acir_gates_aztec_client,
    },
    aes::{aes_encrypt_buffer_cbc, aes_decrypt_buffer_cbc},
    blake2s::{blake2s, blake2s_to_field},
    bn254::{
        bn254_fr_sqrt, bn254_fq_sqrt, G2Point,
        ecc_bn254_g1__mul, ecc_bn254_g1__add, ecc_bn254_g1__neg,
        ecc_bn254_g1__eq, ecc_bn254_g1__is_on_curve,
        ecc_bn254_g2__mul, ecc_bn254_g2__add, ecc_bn254_g2__neg, ecc_bn254_g2__eq,
    },
    ecdsa::{
        ecdsa__compute_public_key, ecdsa__construct_signature_, 
        ecdsa__recover_public_key_from_signature_, ecdsa__verify_signature_,
        ecdsa_r_compute_public_key, ecdsa_r_construct_signature_, 
        ecdsa_r_recover_public_key_from_signature_, ecdsa_r_verify_signature_
    },
    grumpkin::{
        ecc_grumpkin__mul, ecc_grumpkin__add, ecc_grumpkin__batch_mul,
        ecc_grumpkin__get_random_scalar_mod_circuit_modulus, 
        ecc_grumpkin__reduce512_buffer_mod_circuit_modulus,
    },
    models::{Fr, Fq, Point},
    pedersen::{pedersen_commit, pedersen_hash, pedersen_hashes, pedersen_hash_buffer},
    poseidon2::{poseidon2_hash, poseidon2_hashes, poseidon2_permutation},
    schnorr::{
        schnorr_compute_public_key, schnorr_construct_signature, schnorr_verify_signature,
    },
    secp256k1::{
        ecc_secp256k1__mul, ecc_secp256k1__get_random_scalar_mod_circuit_modulus,
        ecc_secp256k1__reduce512_buffer_mod_circuit_modulus,
    },
    traits::{DeserializeBuffer, SerializeBuffer},
};

// Optimized witness processing module (eliminates 4+ seconds of JS overhead)
mod witness_processing;

// Local SRS loading from bundled files (eliminates 4.5+ seconds of network download)
mod local_srs;

// ============================================================================
// Helper Functions - Minimize boilerplate in C ABI exports
// ============================================================================

/// Safely create a slice from raw pointer. Returns None if null.
#[inline]
fn slice_from_ptr<'a>(ptr: *const c_uchar, len: usize) -> Option<&'a [u8]> {
    if ptr.is_null() { None } else { Some(unsafe { slice::from_raw_parts(ptr, len) }) }
}

/// Write fixed-size result to output buffer. Returns false if sizes don't match.
#[inline]
fn write_fixed(result: &[u8], out: *mut c_uchar, size: usize) -> bool {
    if out.is_null() || result.len() != size { return false; }
    unsafe { std::ptr::copy_nonoverlapping(result.as_ptr(), out, size); }
    true
}

/// Write dynamic result to output pointer. Allocates and transfers ownership.
#[inline]
fn write_dynamic(result: Vec<u8>, out_ptr: *mut *mut c_uchar, out_len: *mut usize) -> bool {
    if out_ptr.is_null() || out_len.is_null() || result.is_empty() { return false; }
    let boxed = result.into_boxed_slice();
    unsafe { *out_len = boxed.len(); *out_ptr = Box::into_raw(boxed) as *mut c_uchar; }
    true
}

/// Convert bytes to Fr array (32 bytes per element)
fn bytes_to_fr_array(inputs: &[u8]) -> Vec<Fr> {
    inputs.chunks_exact(32).map(|chunk| {
        let mut data = [0u8; 32];
        data.copy_from_slice(chunk);
        Fr::from_buffer(data)
    }).collect()
}

/// Convert bytes to Point array (64 bytes per element)
fn bytes_to_point_array(inputs: &[u8]) -> Vec<Point> {
    inputs.chunks_exact(64).map(|chunk| {
        let mut data = [0u8; 64];
        data.copy_from_slice(chunk);
        Point::from_buffer(data)
    }).collect()
}

/// Convert Point array to bytes
fn point_array_to_bytes(points: &[Point]) -> Vec<u8> {
    points.iter().flat_map(|p| p.to_buffer()).collect()
}

/// Extract fixed-size array from slice
#[inline]
fn to_array<const N: usize>(slice: &[u8]) -> Option<[u8; N]> {
    slice.try_into().ok()
}

// ============================================================================
// C ABI Exports for JSI
// ============================================================================

/// Free buffers allocated by Rust
#[no_mangle]
pub extern "C" fn bb_free_buffer(ptr: *mut c_uchar, len: usize) {
    if !ptr.is_null() && len > 0 {
        unsafe { let _ = Box::from_raw(slice::from_raw_parts_mut(ptr, len)); }
    }
}

// ========== ACIR Proving ==========

/// Optimized acir_prove_aztec_client with native witness processing
#[no_mangle]
pub extern "C" fn bb_acir_prove_aztec_client(
    raw_steps_ptr: *const c_uchar, raw_steps_len: usize,
    proof_out: *mut *mut c_uchar, proof_len_out: *mut usize,
    vk_out: *mut *mut c_uchar, vk_len_out: *mut usize,
) -> bool {
    let Some(raw_steps) = slice_from_ptr(raw_steps_ptr, raw_steps_len) else { return false; };
    if proof_out.is_null() || vk_out.is_null() || proof_len_out.is_null() || vk_len_out.is_null() {
        return false;
    }
    
    match std::panic::catch_unwind(|| {
        witness_processing::process_and_prove(raw_steps, acir_prove_aztec_client)
    }) {
        Ok(Ok((proof, vk))) => {
            let proof_box = proof.into_boxed_slice();
            let vk_box = vk.into_boxed_slice();
            unsafe {
                *proof_len_out = proof_box.len();
                *proof_out = Box::into_raw(proof_box) as *mut c_uchar;
                *vk_len_out = vk_box.len();
                *vk_out = Box::into_raw(vk_box) as *mut c_uchar;
            }
            true
        }
        Ok(Err(e)) => { eprintln!("[bb_acir_prove_aztec_client] ERROR: {}", e); false }
        Err(e) => { eprintln!("[bb_acir_prove_aztec_client] PANIC: {:?}", e); false }
    }
}

/// Get gate count for Aztec client circuit
#[no_mangle]
pub extern "C" fn bb_acir_gates_aztec_client(
    ivc_inputs_ptr: *const c_uchar, ivc_inputs_len: usize,
    gates_out: *mut *mut c_uchar, gates_len_out: *mut usize,
) -> bool {
    let Some(ivc_inputs) = slice_from_ptr(ivc_inputs_ptr, ivc_inputs_len) else { return false; };
    match std::panic::catch_unwind(|| unsafe { acir_gates_aztec_client(ivc_inputs) }) {
        Ok(gates) => write_dynamic(gates, gates_out, gates_len_out),
        Err(e) => { eprintln!("[bb_acir_gates_aztec_client] PANIC: {:?}", e); false }
    }
}

/// Convert verification key to field elements (Mega Honk)
#[no_mangle]
pub extern "C" fn bb_acir_vk_as_fields_mega_honk(
    vk_ptr: *const c_uchar, vk_len: usize,
    out_ptr: *mut *mut c_uchar, out_len: *mut usize,
) -> bool {
    let Some(vk_buf) = slice_from_ptr(vk_ptr, vk_len) else { return false; };
    match std::panic::catch_unwind(|| unsafe { acir_vk_as_fields_mega_honk(vk_buf) }) {
        Ok(fields) => write_dynamic(fields, out_ptr, out_len),
        Err(e) => { eprintln!("[bb_acir_vk_as_fields_mega_honk] PANIC: {:?}", e); false }
    }
}

// ========== SRS Initialization ==========

/// Initialize BN254 SRS from bundled .local file
#[no_mangle]
pub extern "C" fn bb_srs_init_srs(path_ptr: *const std::os::raw::c_char, num_points: u32) -> bool {
    if path_ptr.is_null() { return false; }
    match std::panic::catch_unwind(|| {
        let path = unsafe { std::ffi::CStr::from_ptr(path_ptr) }.to_str().ok()?;
        local_srs::init_srs(path, num_points).ok()
    }) {
        Ok(Some(())) => true,
        Ok(None) => { eprintln!("[bb_srs_init_srs] ERROR: Failed"); false }
        Err(e) => { eprintln!("[bb_srs_init_srs] PANIC: {:?}", e); false }
    }
}

/// Initialize Grumpkin SRS from bundled .local file
#[no_mangle]
pub extern "C" fn bb_srs_init_grumpkin_srs(path_ptr: *const std::os::raw::c_char, num_points: u32) -> bool {
    if path_ptr.is_null() { return false; }
    match std::panic::catch_unwind(|| {
        let path = unsafe { std::ffi::CStr::from_ptr(path_ptr) }.to_str().ok()?;
        local_srs::init_grumpkin_srs(path, num_points).ok()
    }) {
        Ok(Some(())) => true,
        Ok(None) => { eprintln!("[bb_srs_init_grumpkin_srs] ERROR: Failed"); false }
        Err(e) => { eprintln!("[bb_srs_init_grumpkin_srs] PANIC: {:?}", e); false }
    }
}

// ========== Pedersen ==========

#[no_mangle]
pub extern "C" fn bb_pedersen_commit(
    inputs_ptr: *const c_uchar, inputs_len: usize, hash_index: u32, out: *mut c_uchar,
) -> bool {
    let Some(inputs) = slice_from_ptr(inputs_ptr, inputs_len) else { return false; };
    let fr_inputs = bytes_to_fr_array(inputs);
    let result = unsafe { pedersen_commit(&fr_inputs, hash_index) };
    write_fixed(&result.to_buffer(), out, 64)
}

#[no_mangle]
pub extern "C" fn bb_pedersen_hash(
    inputs_ptr: *const c_uchar, inputs_len: usize, hash_index: u32, out: *mut c_uchar,
) -> bool {
    let Some(inputs) = slice_from_ptr(inputs_ptr, inputs_len) else { return false; };
    let fr_inputs = bytes_to_fr_array(inputs);
    let result = unsafe { pedersen_hash(&fr_inputs, hash_index) };
    write_fixed(&result.to_buffer(), out, 32)
}

#[no_mangle]
pub extern "C" fn bb_pedersen_hashes(
    inputs_ptr: *const c_uchar, inputs_len: usize, hash_index: u32,
    out_ptr: *mut *mut c_uchar, out_len: *mut usize,
) -> bool {
    let Some(inputs) = slice_from_ptr(inputs_ptr, inputs_len) else { return false; };
    let fr_inputs = bytes_to_fr_array(inputs);
    let pairs: Vec<Vec<Fr>> = fr_inputs.chunks(2).map(|c| c.to_vec()).collect();
    let results = unsafe { pedersen_hashes(&pairs, hash_index) };
    let output: Vec<u8> = results.iter().flat_map(|fr| fr.to_buffer()).collect();
    write_dynamic(output, out_ptr, out_len)
}

#[no_mangle]
pub extern "C" fn bb_pedersen_hash_buffer(
    inputs_ptr: *const c_uchar, inputs_len: usize, hash_index: u32, out: *mut c_uchar,
) -> bool {
    let Some(inputs) = slice_from_ptr(inputs_ptr, inputs_len) else { return false; };
    let result = unsafe { pedersen_hash_buffer(inputs, hash_index) };
    write_fixed(&result.to_buffer(), out, 32)
}

// ========== Poseidon2 ==========

#[no_mangle]
pub extern "C" fn bb_poseidon2_hash(
    inputs_ptr: *const c_uchar, inputs_len: usize, out: *mut c_uchar,
) -> bool {
    let Some(inputs) = slice_from_ptr(inputs_ptr, inputs_len) else { return false; };
    let fr_inputs = bytes_to_fr_array(inputs);
    let result = unsafe { poseidon2_hash(&fr_inputs) };
    write_fixed(&result.to_buffer(), out, 32)
}

#[no_mangle]
pub extern "C" fn bb_poseidon2_hashes(
    inputs_ptr: *const c_uchar, inputs_len: usize,
    out_ptr: *mut *mut c_uchar, out_len: *mut usize,
) -> bool {
    let Some(inputs) = slice_from_ptr(inputs_ptr, inputs_len) else { return false; };
    let fr_inputs = bytes_to_fr_array(inputs);
    let results = unsafe { poseidon2_hashes(&fr_inputs) };
    let output: Vec<u8> = results.iter().flat_map(|fr| fr.to_buffer()).collect();
    write_dynamic(output, out_ptr, out_len)
}

#[no_mangle]
pub extern "C" fn bb_poseidon2_permutation(
    inputs_ptr: *const c_uchar, inputs_len: usize,
    out_ptr: *mut *mut c_uchar, out_len: *mut usize,
) -> bool {
    let Some(inputs) = slice_from_ptr(inputs_ptr, inputs_len) else { return false; };
    let fr_inputs = bytes_to_fr_array(inputs);
    let results = unsafe { poseidon2_permutation(&fr_inputs) };
    // Length prefix + Fr elements
    let mut output = Vec::with_capacity(4 + results.len() * 32);
    output.extend_from_slice(&(results.len() as u32).to_be_bytes());
    for fr in results { output.extend_from_slice(&fr.to_buffer()); }
    write_dynamic(output, out_ptr, out_len)
}

// ========== Blake2s ==========

#[no_mangle]
pub extern "C" fn bb_blake2s(
    inputs_ptr: *const c_uchar, inputs_len: usize, out: *mut c_uchar,
) -> bool {
    let Some(inputs) = slice_from_ptr(inputs_ptr, inputs_len) else { return false; };
    write_fixed(&blake2s(inputs), out, 32)
}

#[no_mangle]
pub extern "C" fn bb_blake2s_to_field(
    inputs_ptr: *const c_uchar, inputs_len: usize, out: *mut c_uchar,
) -> bool {
    let Some(inputs) = slice_from_ptr(inputs_ptr, inputs_len) else { return false; };
    write_fixed(&blake2s_to_field(inputs).to_buffer(), out, 32)
}

// ========== AES ==========

#[no_mangle]
pub extern "C" fn bb_aes_encrypt_buffer_cbc(
    input_ptr: *const c_uchar, input_len: usize,
    iv_ptr: *const c_uchar, iv_len: usize,
    key_ptr: *const c_uchar, key_len: usize,
    out_ptr: *mut *mut c_uchar, out_len: *mut usize,
) -> bool {
    if iv_len != 16 || key_len != 16 { return false; }
    let Some(input) = slice_from_ptr(input_ptr, input_len) else { return false; };
    let Some(iv) = slice_from_ptr(iv_ptr, 16).and_then(|s| to_array::<16>(s)) else { return false; };
    let Some(key) = slice_from_ptr(key_ptr, 16).and_then(|s| to_array::<16>(s)) else { return false; };
    let result = unsafe { aes_encrypt_buffer_cbc(input, &iv, &key) };
    write_dynamic(result.to_vec(), out_ptr, out_len)
}

#[no_mangle]
pub extern "C" fn bb_aes_decrypt_buffer_cbc(
    input_ptr: *const c_uchar, input_len: usize,
    iv_ptr: *const c_uchar, iv_len: usize,
    key_ptr: *const c_uchar, key_len: usize,
    out_ptr: *mut *mut c_uchar, out_len: *mut usize,
) -> bool {
    if iv_len != 16 || key_len != 16 { return false; }
    let Some(input) = slice_from_ptr(input_ptr, input_len) else { return false; };
    let Some(iv) = slice_from_ptr(iv_ptr, 16).and_then(|s| to_array::<16>(s)) else { return false; };
    let Some(key) = slice_from_ptr(key_ptr, 16).and_then(|s| to_array::<16>(s)) else { return false; };
    let result = unsafe { aes_decrypt_buffer_cbc(input, &iv, &key) };
    write_dynamic(result.to_vec(), out_ptr, out_len)
}

// ========== BN254 ==========

#[no_mangle]
pub extern "C" fn bb_bn254_fr_sqrt(
    fr_ptr: *const c_uchar, fr_len: usize, out: *mut c_uchar,
) -> bool {
    if fr_len != 32 { return false; }
    let Some(fr_buf) = slice_from_ptr(fr_ptr, 32) else { return false; };
    let Some(fr_arr) = to_array::<32>(fr_buf) else { return false; };
    let fr = Fr::from_buffer(fr_arr);
    
    let result = match unsafe { bn254_fr_sqrt(&fr) } {
        Some(sqrt) => { let mut out = vec![1u8]; out.extend_from_slice(&sqrt.to_buffer()); out }
        None => vec![0u8],
    };
    // Output: 1 byte flag + optional 32 bytes
    if out.is_null() { return false; }
    unsafe { std::ptr::copy_nonoverlapping(result.as_ptr(), out, result.len()); }
    true
}

// ========== Grumpkin ECC ==========

#[no_mangle]
pub extern "C" fn bb_ecc_grumpkin_mul(
    point_ptr: *const c_uchar, point_len: usize,
    scalar_ptr: *const c_uchar, scalar_len: usize,
    out: *mut c_uchar,
) -> bool {
    if point_len != 64 || scalar_len != 32 { return false; }
    let Some(point_buf) = slice_from_ptr(point_ptr, 64) else { return false; };
    let Some(scalar_buf) = slice_from_ptr(scalar_ptr, 32) else { return false; };
    let Some(point_arr) = to_array::<64>(point_buf) else { return false; };
    let Some(scalar_arr) = to_array::<32>(scalar_buf) else { return false; };
    
    let point = Point::from_buffer(point_arr);
    let scalar = Fr::from_buffer(scalar_arr);
    let result = unsafe { ecc_grumpkin__mul(&point, &scalar) };
    write_fixed(&result.to_buffer(), out, 64)
}

#[no_mangle]
pub extern "C" fn bb_ecc_grumpkin_add(
    point_a_ptr: *const c_uchar, point_a_len: usize,
    point_b_ptr: *const c_uchar, point_b_len: usize,
    out: *mut c_uchar,
) -> bool {
    if point_a_len != 64 || point_b_len != 64 { return false; }
    let Some(a_buf) = slice_from_ptr(point_a_ptr, 64) else { return false; };
    let Some(b_buf) = slice_from_ptr(point_b_ptr, 64) else { return false; };
    let Some(a_arr) = to_array::<64>(a_buf) else { return false; };
    let Some(b_arr) = to_array::<64>(b_buf) else { return false; };
    
    let point_a = Point::from_buffer(a_arr);
    let point_b = Point::from_buffer(b_arr);
    let result = unsafe { ecc_grumpkin__add(&point_a, &point_b) };
    write_fixed(&result.to_buffer(), out, 64)
}

#[no_mangle]
pub extern "C" fn bb_ecc_grumpkin_batch_mul(
    points_ptr: *const c_uchar, points_len: usize,
    scalar_ptr: *const c_uchar, num_points: u32,
    out_ptr: *mut *mut c_uchar, out_len: *mut usize,
) -> bool {
    let Some(points_buf) = slice_from_ptr(points_ptr, points_len) else { return false; };
    let Some(scalar_buf) = slice_from_ptr(scalar_ptr, 32) else { return false; };
    let Some(scalar_arr) = to_array::<32>(scalar_buf) else { return false; };
    if points_len != (num_points as usize * 64) { return false; }
    
    let points = bytes_to_point_array(points_buf);
    let scalar = Fr::from_buffer(scalar_arr);
    let results = unsafe { ecc_grumpkin__batch_mul(&points, &scalar) };
    write_dynamic(point_array_to_bytes(&results), out_ptr, out_len)
}

#[no_mangle]
pub extern "C" fn bb_ecc_grumpkin_get_random_scalar_mod_circuit_modulus(out: *mut c_uchar) -> bool {
    let result = unsafe { ecc_grumpkin__get_random_scalar_mod_circuit_modulus() };
    write_fixed(&result.to_buffer(), out, 32)
}

#[no_mangle]
pub extern "C" fn bb_ecc_grumpkin_reduce512_buffer_mod_circuit_modulus(
    input_ptr: *const c_uchar, input_len: usize, out: *mut c_uchar,
) -> bool {
    if input_len != 64 { return false; }
    let Some(input) = slice_from_ptr(input_ptr, 64) else { return false; };
    let Some(input_arr) = to_array::<64>(input) else { return false; };
    let result = unsafe { ecc_grumpkin__reduce512_buffer_mod_circuit_modulus(&input_arr) };
    write_fixed(&result.to_buffer(), out, 32)
}

// ========== ECDSA secp256k1 ==========

#[no_mangle]
pub extern "C" fn bb_ecdsa_compute_public_key(
    private_key_ptr: *const c_uchar, private_key_len: usize, out: *mut c_uchar,
) -> bool {
    if private_key_len != 32 { return false; }
    let Some(pk) = slice_from_ptr(private_key_ptr, 32) else { return false; };
    let Some(pk_arr) = to_array::<32>(pk) else { return false; };
    let result = unsafe { ecdsa__compute_public_key(&pk_arr) };
    write_fixed(&result, out, 64)
}

#[no_mangle]
pub extern "C" fn bb_ecdsa_construct_signature(
    message_ptr: *const c_uchar, message_len: usize,
    private_key_ptr: *const c_uchar, private_key_len: usize,
    out: *mut c_uchar,
) -> bool {
    if private_key_len != 32 { return false; }
    let Some(msg) = slice_from_ptr(message_ptr, message_len) else { return false; };
    let Some(pk) = slice_from_ptr(private_key_ptr, 32) else { return false; };
    let Some(pk_arr) = to_array::<32>(pk) else { return false; };
    
    let (sig_r, sig_s, sig_v) = unsafe { ecdsa__construct_signature_(msg, &pk_arr) };
    let mut result = Vec::with_capacity(65);
    result.extend_from_slice(&sig_r);
    result.extend_from_slice(&sig_s);
    result.push(sig_v);
    write_fixed(&result, out, 65)
}

#[no_mangle]
pub extern "C" fn bb_ecdsa_recover_public_key_from_signature(
    message_ptr: *const c_uchar, message_len: usize,
    signature_ptr: *const c_uchar, signature_len: usize,
    out: *mut c_uchar,
) -> bool {
    if signature_len != 65 { return false; }
    let Some(msg) = slice_from_ptr(message_ptr, message_len) else { return false; };
    let Some(sig) = slice_from_ptr(signature_ptr, 65) else { return false; };
    let Some(r) = to_array::<32>(&sig[0..32]) else { return false; };
    let Some(s) = to_array::<32>(&sig[32..64]) else { return false; };
    let mut v = sig[64];
    
    let result = unsafe { ecdsa__recover_public_key_from_signature_(msg, &r, &s, &mut v) };
    write_fixed(&result, out, 64)
}

#[no_mangle]
pub extern "C" fn bb_ecdsa_verify_signature(
    message_ptr: *const c_uchar, message_len: usize,
    public_key_ptr: *const c_uchar, public_key_len: usize,
    signature_ptr: *const c_uchar, signature_len: usize,
) -> bool {
    if public_key_len != 64 || signature_len != 65 { return false; }
    let Some(msg) = slice_from_ptr(message_ptr, message_len) else { return false; };
    let Some(pubkey) = slice_from_ptr(public_key_ptr, 64) else { return false; };
    let Some(sig) = slice_from_ptr(signature_ptr, 65) else { return false; };
    let Some(pubkey_arr) = to_array::<64>(pubkey) else { return false; };
    let Some(r) = to_array::<32>(&sig[0..32]) else { return false; };
    let Some(s) = to_array::<32>(&sig[32..64]) else { return false; };
    
    unsafe { ecdsa__verify_signature_(msg, &pubkey_arr, &r, &s, &sig[64]) }
}

// ========== ECDSA secp256r1 ==========

#[no_mangle]
pub extern "C" fn bb_ecdsa_r_compute_public_key(
    private_key_ptr: *const c_uchar, private_key_len: usize, out: *mut c_uchar,
) -> bool {
    if private_key_len != 32 { return false; }
    let Some(pk) = slice_from_ptr(private_key_ptr, 32) else { return false; };
    let Some(pk_arr) = to_array::<32>(pk) else { return false; };
    let result = unsafe { ecdsa_r_compute_public_key(&pk_arr) };
    write_fixed(&result, out, 64)
}

#[no_mangle]
pub extern "C" fn bb_ecdsa_r_construct_signature(
    message_ptr: *const c_uchar, message_len: usize,
    private_key_ptr: *const c_uchar, private_key_len: usize,
    out: *mut c_uchar,
) -> bool {
    if private_key_len != 32 { return false; }
    let Some(msg) = slice_from_ptr(message_ptr, message_len) else { return false; };
    let Some(pk) = slice_from_ptr(private_key_ptr, 32) else { return false; };
    let Some(pk_arr) = to_array::<32>(pk) else { return false; };
    
    let (sig_r, sig_s, sig_v) = unsafe { ecdsa_r_construct_signature_(msg, &pk_arr) };
    let mut result = Vec::with_capacity(65);
    result.extend_from_slice(&sig_r);
    result.extend_from_slice(&sig_s);
    result.push(sig_v);
    write_fixed(&result, out, 65)
}

#[no_mangle]
pub extern "C" fn bb_ecdsa_r_recover_public_key_from_signature(
    message_ptr: *const c_uchar, message_len: usize,
    signature_ptr: *const c_uchar, signature_len: usize,
    out: *mut c_uchar,
) -> bool {
    if signature_len != 65 { return false; }
    let Some(msg) = slice_from_ptr(message_ptr, message_len) else { return false; };
    let Some(sig) = slice_from_ptr(signature_ptr, 65) else { return false; };
    let Some(r) = to_array::<32>(&sig[0..32]) else { return false; };
    let Some(s) = to_array::<32>(&sig[32..64]) else { return false; };
    let mut v = sig[64];
    
    let result = unsafe { ecdsa_r_recover_public_key_from_signature_(msg, &r, &s, &mut v) };
    write_fixed(&result, out, 64)
}

#[no_mangle]
pub extern "C" fn bb_ecdsa_r_verify_signature(
    message_ptr: *const c_uchar, message_len: usize,
    public_key_ptr: *const c_uchar, public_key_len: usize,
    signature_ptr: *const c_uchar, signature_len: usize,
) -> bool {
    if public_key_len != 64 || signature_len != 65 { return false; }
    let Some(msg) = slice_from_ptr(message_ptr, message_len) else { return false; };
    let Some(pubkey) = slice_from_ptr(public_key_ptr, 64) else { return false; };
    let Some(sig) = slice_from_ptr(signature_ptr, 65) else { return false; };
    let Some(pubkey_arr) = to_array::<64>(pubkey) else { return false; };
    let Some(r) = to_array::<32>(&sig[0..32]) else { return false; };
    let Some(s) = to_array::<32>(&sig[32..64]) else { return false; };
    
    unsafe { ecdsa_r_verify_signature_(msg, &pubkey_arr, &r, &s, &sig[64]) }
}

// ========== Schnorr ==========

#[no_mangle]
pub extern "C" fn bb_schnorr_compute_public_key(
    private_key_ptr: *const c_uchar, private_key_len: usize, out: *mut c_uchar,
) -> bool {
    if private_key_len != 32 { return false; }
    let Some(pk) = slice_from_ptr(private_key_ptr, 32) else { return false; };
    let Some(pk_arr) = to_array::<32>(pk) else { return false; };
    let fr_key = Fr::from_buffer(pk_arr);
    let result = unsafe { schnorr_compute_public_key(&fr_key) };
    write_fixed(&result.to_buffer(), out, 64)
}

#[no_mangle]
pub extern "C" fn bb_schnorr_construct_signature(
    message_ptr: *const c_uchar, message_len: usize,
    private_key_ptr: *const c_uchar, private_key_len: usize,
    out_ptr: *mut *mut c_uchar, out_len: *mut usize,
) -> bool {
    if private_key_len != 32 { return false; }
    let Some(msg) = slice_from_ptr(message_ptr, message_len) else { return false; };
    let Some(pk) = slice_from_ptr(private_key_ptr, 32) else { return false; };
    let Some(pk_arr) = to_array::<32>(pk) else { return false; };
    
    let fr_key = Fr::from_buffer(pk_arr);
    let (s, e) = unsafe { schnorr_construct_signature(msg, &fr_key) };
    let mut result = Vec::with_capacity(64);
    result.extend_from_slice(&s);
    result.extend_from_slice(&e);
    write_dynamic(result, out_ptr, out_len)
}

#[no_mangle]
pub extern "C" fn bb_schnorr_verify_signature(
    message_ptr: *const c_uchar, message_len: usize,
    public_key_ptr: *const c_uchar, public_key_len: usize,
    signature_ptr: *const c_uchar, signature_len: usize,
) -> bool {
    if public_key_len != 64 || signature_len != 64 { return false; }
    let Some(msg) = slice_from_ptr(message_ptr, message_len) else { return false; };
    let Some(pubkey) = slice_from_ptr(public_key_ptr, 64) else { return false; };
    let Some(sig) = slice_from_ptr(signature_ptr, 64) else { return false; };
    let Some(pubkey_arr) = to_array::<64>(pubkey) else { return false; };
    let Some(mut s) = to_array::<32>(&sig[0..32]) else { return false; };
    let Some(mut e) = to_array::<32>(&sig[32..64]) else { return false; };
    
    let point_key = Point::from_buffer(pubkey_arr);
    unsafe { schnorr_verify_signature(msg, &point_key, &mut s, &mut e) }
}

// ========== Secp256k1 ECC ==========

#[no_mangle]
pub extern "C" fn bb_ecc_secp256k1_mul(
    point_ptr: *const c_uchar, point_len: usize,
    scalar_ptr: *const c_uchar, scalar_len: usize,
    out: *mut c_uchar,
) -> bool {
    if point_len != 64 || scalar_len != 32 { return false; }
    let Some(point_buf) = slice_from_ptr(point_ptr, 64) else { return false; };
    let Some(scalar_buf) = slice_from_ptr(scalar_ptr, 32) else { return false; };
    let Some(point_arr) = to_array::<64>(point_buf) else { return false; };
    let Some(scalar_arr) = to_array::<32>(scalar_buf) else { return false; };
    
    let point = Point::from_buffer(point_arr);
    let scalar = Fr::from_buffer(scalar_arr);
    let result = unsafe { ecc_secp256k1__mul(&point, &scalar) };
    write_fixed(&result.to_buffer(), out, 64)
}

#[no_mangle]
pub extern "C" fn bb_ecc_secp256k1_get_random_scalar_mod_circuit_modulus(out: *mut c_uchar) -> bool {
    let result = unsafe { ecc_secp256k1__get_random_scalar_mod_circuit_modulus() };
    write_fixed(&result.to_buffer(), out, 32)
}

#[no_mangle]
pub extern "C" fn bb_ecc_secp256k1_reduce512_buffer_mod_circuit_modulus(
    input_ptr: *const c_uchar, input_len: usize, out: *mut c_uchar,
) -> bool {
    if input_len != 64 { return false; }
    let Some(input) = slice_from_ptr(input_ptr, 64) else { return false; };
    let Some(input_arr) = to_array::<64>(input) else { return false; };
    let result = unsafe { ecc_secp256k1__reduce512_buffer_mod_circuit_modulus(&input_arr) };
    write_fixed(&result.to_buffer(), out, 32)
}

// ========== BN254 Fq (base field) ==========

#[no_mangle]
pub extern "C" fn bb_bn254_fq_sqrt(
    input_ptr: *const c_uchar, input_len: usize, out: *mut c_uchar,
) -> bool {
    if input_len != 32 { return false; }
    let Some(input_buf) = slice_from_ptr(input_ptr, 32) else { return false; };
    let Some(input_arr) = to_array::<32>(input_buf) else { return false; };
    let fq = Fq::from_buffer(input_arr);
    
    let result = match unsafe { bn254_fq_sqrt(&fq) } {
        Some(sqrt) => { let mut out = vec![1u8]; out.extend_from_slice(&sqrt.to_buffer()); out }
        None => vec![0u8],
    };
    // Output: 1 byte flag + optional 32 bytes
    if out.is_null() { return false; }
    unsafe { std::ptr::copy_nonoverlapping(result.as_ptr(), out, result.len()); }
    true
}

// ========== BN254 G1 ECC ==========

#[no_mangle]
pub extern "C" fn bb_ecc_bn254_g1_mul(
    point_ptr: *const c_uchar, point_len: usize,
    scalar_ptr: *const c_uchar, scalar_len: usize,
    out: *mut c_uchar,
) -> bool {
    if point_len != 64 || scalar_len != 32 { return false; }
    let Some(point_buf) = slice_from_ptr(point_ptr, 64) else { return false; };
    let Some(scalar_buf) = slice_from_ptr(scalar_ptr, 32) else { return false; };
    let Some(point_arr) = to_array::<64>(point_buf) else { return false; };
    let Some(scalar_arr) = to_array::<32>(scalar_buf) else { return false; };
    
    let point = Point::from_buffer(point_arr);
    let scalar = Fr::from_buffer(scalar_arr);
    let result = unsafe { ecc_bn254_g1__mul(&point, &scalar) };
    write_fixed(&result.to_buffer(), out, 64)
}

#[no_mangle]
pub extern "C" fn bb_ecc_bn254_g1_add(
    point_a_ptr: *const c_uchar, point_a_len: usize,
    point_b_ptr: *const c_uchar, point_b_len: usize,
    out: *mut c_uchar,
) -> bool {
    if point_a_len != 64 || point_b_len != 64 { return false; }
    let Some(a_buf) = slice_from_ptr(point_a_ptr, 64) else { return false; };
    let Some(b_buf) = slice_from_ptr(point_b_ptr, 64) else { return false; };
    let Some(a_arr) = to_array::<64>(a_buf) else { return false; };
    let Some(b_arr) = to_array::<64>(b_buf) else { return false; };
    
    let point_a = Point::from_buffer(a_arr);
    let point_b = Point::from_buffer(b_arr);
    let result = unsafe { ecc_bn254_g1__add(&point_a, &point_b) };
    write_fixed(&result.to_buffer(), out, 64)
}

#[no_mangle]
pub extern "C" fn bb_ecc_bn254_g1_neg(
    point_ptr: *const c_uchar, point_len: usize, out: *mut c_uchar,
) -> bool {
    if point_len != 64 { return false; }
    let Some(point_buf) = slice_from_ptr(point_ptr, 64) else { return false; };
    let Some(point_arr) = to_array::<64>(point_buf) else { return false; };
    
    let point = Point::from_buffer(point_arr);
    let result = unsafe { ecc_bn254_g1__neg(&point) };
    write_fixed(&result.to_buffer(), out, 64)
}

#[no_mangle]
pub extern "C" fn bb_ecc_bn254_g1_eq(
    point_a_ptr: *const c_uchar, point_a_len: usize,
    point_b_ptr: *const c_uchar, point_b_len: usize,
) -> bool {
    if point_a_len != 64 || point_b_len != 64 { return false; }
    let Some(a_buf) = slice_from_ptr(point_a_ptr, 64) else { return false; };
    let Some(b_buf) = slice_from_ptr(point_b_ptr, 64) else { return false; };
    let Some(a_arr) = to_array::<64>(a_buf) else { return false; };
    let Some(b_arr) = to_array::<64>(b_buf) else { return false; };
    
    let point_a = Point::from_buffer(a_arr);
    let point_b = Point::from_buffer(b_arr);
    unsafe { ecc_bn254_g1__eq(&point_a, &point_b) }
}

#[no_mangle]
pub extern "C" fn bb_ecc_bn254_g1_is_on_curve(
    point_ptr: *const c_uchar, point_len: usize,
) -> bool {
    if point_len != 64 { return false; }
    let Some(point_buf) = slice_from_ptr(point_ptr, 64) else { return false; };
    let Some(point_arr) = to_array::<64>(point_buf) else { return false; };
    
    let point = Point::from_buffer(point_arr);
    unsafe { ecc_bn254_g1__is_on_curve(&point) }
}

// ========== BN254 G2 ECC ==========

#[no_mangle]
pub extern "C" fn bb_ecc_bn254_g2_mul(
    point_ptr: *const c_uchar, point_len: usize,
    scalar_ptr: *const c_uchar, scalar_len: usize,
    out: *mut c_uchar,
) -> bool {
    if point_len != 128 || scalar_len != 32 { return false; }
    let Some(point_buf) = slice_from_ptr(point_ptr, 128) else { return false; };
    let Some(scalar_buf) = slice_from_ptr(scalar_ptr, 32) else { return false; };
    let Some(point_arr) = to_array::<128>(point_buf) else { return false; };
    let Some(scalar_arr) = to_array::<32>(scalar_buf) else { return false; };
    
    let point = G2Point::from_buffer(point_arr);
    let scalar = Fr::from_buffer(scalar_arr);
    let result = unsafe { ecc_bn254_g2__mul(&point, &scalar) };
    write_fixed(&result.to_buffer(), out, 128)
}

#[no_mangle]
pub extern "C" fn bb_ecc_bn254_g2_add(
    point_a_ptr: *const c_uchar, point_a_len: usize,
    point_b_ptr: *const c_uchar, point_b_len: usize,
    out: *mut c_uchar,
) -> bool {
    if point_a_len != 128 || point_b_len != 128 { return false; }
    let Some(a_buf) = slice_from_ptr(point_a_ptr, 128) else { return false; };
    let Some(b_buf) = slice_from_ptr(point_b_ptr, 128) else { return false; };
    let Some(a_arr) = to_array::<128>(a_buf) else { return false; };
    let Some(b_arr) = to_array::<128>(b_buf) else { return false; };
    
    let point_a = G2Point::from_buffer(a_arr);
    let point_b = G2Point::from_buffer(b_arr);
    let result = unsafe { ecc_bn254_g2__add(&point_a, &point_b) };
    write_fixed(&result.to_buffer(), out, 128)
}

#[no_mangle]
pub extern "C" fn bb_ecc_bn254_g2_neg(
    point_ptr: *const c_uchar, point_len: usize, out: *mut c_uchar,
) -> bool {
    if point_len != 128 { return false; }
    let Some(point_buf) = slice_from_ptr(point_ptr, 128) else { return false; };
    let Some(point_arr) = to_array::<128>(point_buf) else { return false; };
    
    let point = G2Point::from_buffer(point_arr);
    let result = unsafe { ecc_bn254_g2__neg(&point) };
    write_fixed(&result.to_buffer(), out, 128)
}

#[no_mangle]
pub extern "C" fn bb_ecc_bn254_g2_eq(
    point_a_ptr: *const c_uchar, point_a_len: usize,
    point_b_ptr: *const c_uchar, point_b_len: usize,
) -> bool {
    if point_a_len != 128 || point_b_len != 128 { return false; }
    let Some(a_buf) = slice_from_ptr(point_a_ptr, 128) else { return false; };
    let Some(b_buf) = slice_from_ptr(point_b_ptr, 128) else { return false; };
    let Some(a_arr) = to_array::<128>(a_buf) else { return false; };
    let Some(b_arr) = to_array::<128>(b_buf) else { return false; };
    
    let point_a = G2Point::from_buffer(a_arr);
    let point_b = G2Point::from_buffer(b_arr);
    unsafe { ecc_bn254_g2__eq(&point_a, &point_b) }
}
