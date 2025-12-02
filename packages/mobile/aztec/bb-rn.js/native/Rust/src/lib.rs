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
//! Objective-C++ (BBNativeJSI.mm)
//!     ↓ C ABI (bbrn.h - extern "C" functions)
//! Rust (libbbrn.a - this crate)
//!     ↓ FFI
//! C++ Barretenberg
//! ```

use bb_rs::barretenberg_api::{
    acir::{
        acir_vk_as_fields_mega_honk,
        acir_prove_aztec_client as rs_acir_prove_aztec_client,
        acir_verify_aztec_client as rs_acir_verify_aztec_client,
        acir_gates_aztec_client as rs_acir_gates_aztec_client,
    },
    aes::{aes_encrypt_buffer_cbc, aes_decrypt_buffer_cbc},
    blake2s::{blake2s, blake2s_to_field},
    bn254::bn254_fr_sqrt,
    ecdsa::{
        ecdsa__compute_public_key, ecdsa__construct_signature_, ecdsa__recover_public_key_from_signature_, ecdsa__verify_signature_,
        ecdsa_r_compute_public_key, ecdsa_r_construct_signature_, ecdsa_r_recover_public_key_from_signature_, ecdsa_r_verify_signature_
    },
    grumpkin::{
        ecc_grumpkin__mul, ecc_grumpkin__add, ecc_grumpkin__batch_mul,
        ecc_grumpkin__get_random_scalar_mod_circuit_modulus, ecc_grumpkin__reduce512_buffer_mod_circuit_modulus,
    },
    models::{Fr, Point},
    pedersen::{pedersen_commit, pedersen_hash, pedersen_hashes, pedersen_hash_buffer},
    poseidon2::{poseidon2_hash, poseidon2_hashes, poseidon2_permutation},
    schnorr::{
        schnorr_compute_public_key, schnorr_construct_signature, schnorr_verify_signature,
        schnorr_multisig_create_multisig_public_key,
    },
    secp256k1::{
        ecc_secp256k1__mul, ecc_secp256k1__get_random_scalar_mod_circuit_modulus,
        ecc_secp256k1__reduce512_buffer_mod_circuit_modulus,
    },
    srs::{init_srs, init_grumpkin_srs},
    traits::{DeserializeBuffer, SerializeBuffer},
};

// Optimized witness processing module (eliminates 4+ seconds of JS overhead)
mod witness_processing;

// Local SRS loading from bundled files (eliminates 4.5+ seconds of network download)
mod local_srs;

/// Struct to hold proof and verification key returned from acir_prove_aztec_client
pub struct ProofAndVk {
    pub proof: Vec<u8>,
    pub vk: Vec<u8>,
}

impl ProofAndVk {
    pub fn proof(&self) -> Vec<u8> {
        self.proof.clone()
    }
    
    pub fn vk(&self) -> Vec<u8> {
        self.vk.clone()
    }
}

// ============================================================================
// Internal Helper Functions
// ============================================================================
// Note: These functions have "_swift" suffix for historical reasons (they were
// originally created for Swift bridge). They are now used internally by the
// C ABI functions below. The suffix is kept to avoid a large refactor.
// All unused functions from the old Swift bridge have been removed.

// Helper function to convert bytes to Fr array
fn bytes_to_fr_array(inputs: &[u8]) -> Vec<Fr> {
    let fr_count = inputs.len() / 32;
    let mut fr_inputs = Vec::with_capacity(fr_count);
    for i in 0..fr_count {
        let start = i * 32;
        let end = start + 32;
        let input_slice = &inputs[start..end];
        let mut fr_data = [0u8; 32];
        fr_data.copy_from_slice(input_slice);
        fr_inputs.push(Fr::from_buffer(fr_data));
    }
    fr_inputs
}

// Helper function to convert bytes to Point array
fn bytes_to_point_array(inputs: &[u8]) -> Vec<Point> {
    let point_count = inputs.len() / 64;
    let mut point_inputs = Vec::with_capacity(point_count);
    for i in 0..point_count {
        let start = i * 64;
        let end = start + 64;
        let input_slice = &inputs[start..end];
        let mut point_data = [0u8; 64];
        point_data.copy_from_slice(input_slice);
        point_inputs.push(Point::from_buffer(point_data));
    }
    point_inputs
}

// Helper function to convert Point array to bytes
fn point_array_to_bytes(points: &[Point]) -> Vec<u8> {
    let mut result = Vec::with_capacity(points.len() * 64);
    for point in points {
        result.extend_from_slice(&point.to_buffer());
    }
    result
}

// ACIR
fn acir_vk_as_fields_mega_honk_swift(vk_buf: &[u8]) -> Vec<u8> {
    unsafe { acir_vk_as_fields_mega_honk(vk_buf) }
}

fn acir_verify_aztec_client_swift(proof_buf: &[u8], vk_buf: &[u8]) -> bool {
    unsafe { rs_acir_verify_aztec_client(proof_buf, vk_buf) }
}

fn acir_gates_aztec_client_swift(ivc_inputs_buf: &[u8]) -> Vec<u8> {
    unsafe { rs_acir_gates_aztec_client(ivc_inputs_buf) }
}

// AES
fn aes_encrypt_buffer_cbc_swift(input: &[u8], iv: &[u8], key: &[u8]) -> Vec<u8> {
    if iv.len() != 16 || key.len() != 16 {
        return vec![];
    }
    let iv_array: [u8; 16] = iv.try_into().unwrap_or([0; 16]);
    let key_array: [u8; 16] = key.try_into().unwrap_or([0; 16]);
    
    let result = unsafe { aes_encrypt_buffer_cbc(input, &iv_array, &key_array) };
    result.to_vec()
}

fn aes_decrypt_buffer_cbc_swift(input: &[u8], iv: &[u8], key: &[u8]) -> Vec<u8> {
    if iv.len() != 16 || key.len() != 16 {
        return vec![];
    }
    let iv_array: [u8; 16] = iv.try_into().unwrap_or([0; 16]);
    let key_array: [u8; 16] = key.try_into().unwrap_or([0; 16]);
    
    let result = unsafe { aes_decrypt_buffer_cbc(input, &iv_array, &key_array) };
    result.to_vec()
}

// Blake2s
fn blake2s_swift(inputs: &[u8]) -> Vec<u8> {
    blake2s(inputs).to_vec()
}

fn blake2s_to_field_swift(inputs: &[u8]) -> Vec<u8> {
    blake2s_to_field(inputs).to_buffer()
}

// BN254 Field Operations
fn bn254_fr_sqrt_swift(fr_buf: &[u8]) -> Vec<u8> {
    if fr_buf.len() != 32 {
        return vec![];
    }
    let fr_array: [u8; 32] = fr_buf.try_into().unwrap_or([0; 32]);
    let fr = Fr::from_buffer(fr_array);
    
    // Call bn254_fr_sqrt which returns Option<Fr>
    let result = unsafe { bn254_fr_sqrt(&fr) };
    
    // Format: [is_sqrt: 1 byte, sqrt_value: 32 bytes if is_sqrt=1]
    match result {
        Some(sqrt_fr) => {
            let mut output = Vec::with_capacity(33);
            output.push(1); // is_sqrt = true
            output.extend_from_slice(&sqrt_fr.to_buffer());
            output
        }
        None => {
            vec![0] // is_sqrt = false
        }
    }
}

// ECDSA secp256k1
fn ecdsa_compute_public_key_swift(private_key: &[u8]) -> Vec<u8> {
    if private_key.len() != 32 {
        return vec![];
    }
    let key_array: [u8; 32] = private_key.try_into().unwrap_or([0; 32]);
    let result = unsafe { ecdsa__compute_public_key(&key_array) };
    result.to_vec()
}

fn ecdsa_construct_signature_swift(message: &[u8], private_key: &[u8]) -> Vec<u8> {
    if private_key.len() != 32 {
        return vec![];
    }
    let key_array: [u8; 32] = private_key.try_into().unwrap_or([0; 32]);
    let (sig_r, sig_s, sig_v) = unsafe { ecdsa__construct_signature_(message, &key_array) };
    
    let mut result = Vec::with_capacity(65);
    result.extend_from_slice(&sig_r);
    result.extend_from_slice(&sig_s);
    result.push(sig_v);
    result
}

fn ecdsa_recover_public_key_from_signature_swift(message: &[u8], sig_r: &[u8], sig_s: &[u8], sig_v: u8) -> Vec<u8> {
    if sig_r.len() != 32 || sig_s.len() != 32 {
        return vec![];
    }
    let r_array: [u8; 32] = sig_r.try_into().unwrap_or([0; 32]);
    let s_array: [u8; 32] = sig_s.try_into().unwrap_or([0; 32]);
    let mut v = sig_v;
    
    let result = unsafe { ecdsa__recover_public_key_from_signature_(message, &r_array, &s_array, &mut v) };
    result.to_vec()
}

fn ecdsa_verify_signature_swift(message: &[u8], public_key: &[u8], sig_r: &[u8], sig_s: &[u8], sig_v: u8) -> bool {
    if public_key.len() != 64 || sig_r.len() != 32 || sig_s.len() != 32 {
        return false;
    }
    let pub_key_array: [u8; 64] = public_key.try_into().unwrap_or([0; 64]);
    let r_array: [u8; 32] = sig_r.try_into().unwrap_or([0; 32]);
    let s_array: [u8; 32] = sig_s.try_into().unwrap_or([0; 32]);
    
    unsafe { ecdsa__verify_signature_(message, &pub_key_array, &r_array, &s_array, &sig_v) }
}

// ECDSA secp256r1
fn ecdsa_r_compute_public_key_swift(private_key: &[u8]) -> Vec<u8> {
    if private_key.len() != 32 {
        return vec![];
    }
    let key_array: [u8; 32] = private_key.try_into().unwrap_or([0; 32]);
    let result = unsafe { ecdsa_r_compute_public_key(&key_array) };
    result.to_vec()
}

fn ecdsa_r_construct_signature_swift(message: &[u8], private_key: &[u8]) -> Vec<u8> {
    if private_key.len() != 32 {
        return vec![];
    }
    let key_array: [u8; 32] = private_key.try_into().unwrap_or([0; 32]);
    let (sig_r, sig_s, sig_v) = unsafe { ecdsa_r_construct_signature_(message, &key_array) };
    
    let mut result = Vec::with_capacity(65);
    result.extend_from_slice(&sig_r);
    result.extend_from_slice(&sig_s);
    result.push(sig_v);
    result
}

fn ecdsa_r_recover_public_key_from_signature_swift(message: &[u8], sig_r: &[u8], sig_s: &[u8], sig_v: u8) -> Vec<u8> {
    if sig_r.len() != 32 || sig_s.len() != 32 {
        return vec![];
    }
    let r_array: [u8; 32] = sig_r.try_into().unwrap_or([0; 32]);
    let s_array: [u8; 32] = sig_s.try_into().unwrap_or([0; 32]);
    let mut v = sig_v;
    
    let result = unsafe { ecdsa_r_recover_public_key_from_signature_(message, &r_array, &s_array, &mut v) };
    result.to_vec()
}

fn ecdsa_r_verify_signature_swift(message: &[u8], public_key: &[u8], sig_r: &[u8], sig_s: &[u8], sig_v: u8) -> bool {
    if public_key.len() != 64 || sig_r.len() != 32 || sig_s.len() != 32 {
        return false;
    }
    let pub_key_array: [u8; 64] = public_key.try_into().unwrap_or([0; 64]);
    let r_array: [u8; 32] = sig_r.try_into().unwrap_or([0; 32]);
    let s_array: [u8; 32] = sig_s.try_into().unwrap_or([0; 32]);
    
    unsafe { ecdsa_r_verify_signature_(message, &pub_key_array, &r_array, &s_array, &sig_v) }
}

// Grumpkin
fn ecc_grumpkin_mul_swift(point_buf: &[u8], scalar_buf: &[u8]) -> Vec<u8> {
    if point_buf.len() != 64 || scalar_buf.len() != 32 {
        return vec![];
    }
    let mut point_data = [0u8; 64];
    let mut scalar_data = [0u8; 32];
    point_data.copy_from_slice(point_buf);
    scalar_data.copy_from_slice(scalar_buf);
    
    let point = Point::from_buffer(point_data);
    let scalar = Fr::from_buffer(scalar_data);
    let result = unsafe { ecc_grumpkin__mul(&point, &scalar) };
    result.to_buffer()
}

fn ecc_grumpkin_add_swift(point_a_buf: &[u8], point_b_buf: &[u8]) -> Vec<u8> {
    if point_a_buf.len() != 64 || point_b_buf.len() != 64 {
        return vec![];
    }
    let mut point_a_data = [0u8; 64];
    let mut point_b_data = [0u8; 64];
    point_a_data.copy_from_slice(point_a_buf);
    point_b_data.copy_from_slice(point_b_buf);
    
    let point_a = Point::from_buffer(point_a_data);
    let point_b = Point::from_buffer(point_b_data);
    let result = unsafe { ecc_grumpkin__add(&point_a, &point_b) };
    result.to_buffer()
}

fn ecc_grumpkin_batch_mul_swift(points_buf: &[u8], scalar_buf: &[u8], num_points: u32) -> Vec<u8> {
    if scalar_buf.len() != 32 || points_buf.len() != (num_points as usize * 64) {
        return vec![];
    }
    
    let points = bytes_to_point_array(points_buf);
    let mut scalar_data = [0u8; 32];
    scalar_data.copy_from_slice(scalar_buf);
    let scalar = Fr::from_buffer(scalar_data);
    
    let results = unsafe { ecc_grumpkin__batch_mul(&points, &scalar) };
    point_array_to_bytes(&results)
}

fn ecc_grumpkin_get_random_scalar_mod_circuit_modulus_swift() -> Vec<u8> {
    let result = unsafe { ecc_grumpkin__get_random_scalar_mod_circuit_modulus() };
    result.to_buffer()
}

fn ecc_grumpkin_reduce512_buffer_mod_circuit_modulus_swift(input: &[u8]) -> Vec<u8> {
    if input.len() != 64 {
        return vec![];
    }
    let mut input_data = [0u8; 64];
    input_data.copy_from_slice(input);
    
    let result = unsafe { ecc_grumpkin__reduce512_buffer_mod_circuit_modulus(&input_data) };
    result.to_buffer()
}

// Pedersen
fn pedersen_commit_swift(inputs: &[u8], hash_index: u32) -> Vec<u8> {
    let fr_inputs = bytes_to_fr_array(inputs);
    let result = unsafe { pedersen_commit(&fr_inputs, hash_index) };
    result.to_buffer()
}

fn pedersen_hash_swift(inputs: &[u8], hash_index: u32) -> Vec<u8> {
    let fr_inputs = bytes_to_fr_array(inputs);
    let result = unsafe { pedersen_hash(&fr_inputs, hash_index) };
    result.to_buffer()
}

fn pedersen_hashes_swift(inputs: &[u8], hash_index: u32) -> Vec<u8> {
    // Convert input bytes to Vec<Vec<Fr>> for pairs
    let fr_inputs = bytes_to_fr_array(inputs);
    let pairs: Vec<Vec<Fr>> = fr_inputs.chunks(2).map(|chunk| chunk.to_vec()).collect();
    
    let results = unsafe { pedersen_hashes(&pairs, hash_index) };
    let mut output = Vec::with_capacity(results.len() * 32);
    for fr in results {
        output.extend_from_slice(&fr.to_buffer());
    }
    output
}

fn pedersen_hash_buffer_swift(inputs: &[u8], hash_index: u32) -> Vec<u8> {
    let result = unsafe { pedersen_hash_buffer(inputs, hash_index) };
    result.to_buffer()
}

// Poseidon2
fn poseidon2_hash_swift(inputs: &[u8]) -> Vec<u8> {
    let fr_inputs = bytes_to_fr_array(inputs);
    let result = unsafe { poseidon2_hash(&fr_inputs) };
    result.to_buffer()
}

fn poseidon2_hashes_swift(inputs: &[u8]) -> Vec<u8> {
    let fr_inputs = bytes_to_fr_array(inputs);
    let results = unsafe { poseidon2_hashes(&fr_inputs) };
    
    let mut output = Vec::with_capacity(results.len() * 32);
    for fr in results {
        output.extend_from_slice(&fr.to_buffer());
    }
    output
}

fn poseidon2_permutation_swift(inputs: &[u8]) -> Vec<u8> {
    let fr_inputs = bytes_to_fr_array(inputs);
    let results = unsafe { poseidon2_permutation(&fr_inputs) };
    
    // Serialize as vector with length prefix (to match WASM API)
    let mut output = Vec::with_capacity(4 + results.len() * 32);
    output.extend_from_slice(&(results.len() as u32).to_be_bytes());
    for fr in results {
        output.extend_from_slice(&fr.to_buffer());
    }
    output
}

// Schnorr
pub fn schnorr_compute_public_key_swift(private_key: &[u8]) -> Vec<u8> {
    if private_key.len() != 32 {
        return vec![];
    }
    let mut key_data = [0u8; 32];
    key_data.copy_from_slice(private_key);
    let fr_key = Fr::from_buffer(key_data);
    
    let result = unsafe { schnorr_compute_public_key(&fr_key) };
    result.to_buffer()
}

pub fn schnorr_construct_signature_swift(message: &[u8], private_key: &[u8]) -> Vec<u8> {
    if private_key.len() != 32 {
        return vec![];
    }
    let mut key_data = [0u8; 32];
    key_data.copy_from_slice(private_key);
    let fr_key = Fr::from_buffer(key_data);
    
    let (s, e) = unsafe { schnorr_construct_signature(message, &fr_key) };
    let mut result = Vec::with_capacity(64);
    result.extend_from_slice(&s);
    result.extend_from_slice(&e);
    result
}

pub fn schnorr_verify_signature_swift(message: &[u8], public_key: &[u8], sig_s: &[u8], sig_e: &[u8]) -> bool {
    if public_key.len() != 64 || sig_s.len() != 32 || sig_e.len() != 32 {
        return false;
    }
    let mut pub_key_data = [0u8; 64];
    let mut s_data = [0u8; 32];
    let mut e_data = [0u8; 32];
    pub_key_data.copy_from_slice(public_key);
    s_data.copy_from_slice(sig_s);
    e_data.copy_from_slice(sig_e);
    
    let point_key = Point::from_buffer(pub_key_data);
    
    unsafe { schnorr_verify_signature(message, &point_key, &mut s_data, &mut e_data) }
}

// Secp256k1
pub fn ecc_secp256k1_mul_swift(point_buf: &[u8], scalar_buf: &[u8]) -> Vec<u8> {
    if point_buf.len() != 64 || scalar_buf.len() != 32 {
        return vec![];
    }
    let mut point_data = [0u8; 64];
    let mut scalar_data = [0u8; 32];
    point_data.copy_from_slice(point_buf);
    scalar_data.copy_from_slice(scalar_buf);
    
    let point = Point::from_buffer(point_data);
    let scalar = Fr::from_buffer(scalar_data);
    let result = unsafe { ecc_secp256k1__mul(&point, &scalar) };
    result.to_buffer()
}

pub fn ecc_secp256k1_get_random_scalar_mod_circuit_modulus_swift() -> Vec<u8> {
    let result = unsafe { ecc_secp256k1__get_random_scalar_mod_circuit_modulus() };
    result.to_buffer()
}

pub fn ecc_secp256k1_reduce512_buffer_mod_circuit_modulus_swift(input: &[u8]) -> Vec<u8> {
    if input.len() != 64 {
        return vec![];
    }
    let mut input_data = [0u8; 64];
    input_data.copy_from_slice(input);
    
    let result = unsafe { ecc_secp256k1__reduce512_buffer_mod_circuit_modulus(&input_data) };
    result.to_buffer()
}

// ============================================================================
// C ABI for JSI (zero-copy bridge from ObjC++)
// ============================================================================

use std::os::raw::c_uchar;
use std::slice;

/// C ABI wrapper for acir_prove_aztec_client (for JSI)
/// Returns true on success, false on error
/// Caller must free proof_out and vk_out using bb_free_buffer
#[no_mangle]
pub extern "C" fn bb_acir_prove_aztec_client(
    ivc_inputs_ptr: *const c_uchar,
    ivc_inputs_len: usize,
    proof_out: *mut *mut c_uchar,
    proof_len_out: *mut usize,
    vk_out: *mut *mut c_uchar,
    vk_len_out: *mut usize,
) -> bool {
    // Validate pointers
    if ivc_inputs_ptr.is_null() || proof_out.is_null() || vk_out.is_null() 
        || proof_len_out.is_null() || vk_len_out.is_null() {
        eprintln!("[bb_acir_prove_aztec_client] ERROR: Null pointer passed");
        return false;
    }
    
    println!("[bb_acir_prove_aztec_client] Called with {} bytes", ivc_inputs_len);
    
    // Create slice from raw pointer (zero-copy!)
    let ivc_inputs = unsafe { slice::from_raw_parts(ivc_inputs_ptr, ivc_inputs_len) };
    
    // Call the underlying bb_rs function
    let result = std::panic::catch_unwind(|| {
        unsafe { rs_acir_prove_aztec_client(ivc_inputs) }
    });
    
    match result {
        Ok((proof, vk)) => {
            println!("[bb_acir_prove_aztec_client] Success! Proof: {} bytes, VK: {} bytes", proof.len(), vk.len());
            
            // Allocate and return proof
            let proof_box = proof.into_boxed_slice();
            unsafe {
                *proof_len_out = proof_box.len();
                *proof_out = Box::into_raw(proof_box) as *mut c_uchar;
            }
            
            // Allocate and return vk
            let vk_box = vk.into_boxed_slice();
            unsafe {
                *vk_len_out = vk_box.len();
                *vk_out = Box::into_raw(vk_box) as *mut c_uchar;
            }
            
            true
        }
        Err(e) => {
            eprintln!("[bb_acir_prove_aztec_client] ERROR: bb_rs panicked: {:?}", e);
            false
        }
    }
}

/// C ABI wrapper for OPTIMIZED acir_prove_aztec_client_v2 (for JSI)
/// 
/// This version performs all witness processing natively, eliminating ~4 seconds of JS overhead:
/// - Native gzip decompression (10-30x faster)
/// - Native hex parsing and witness serialization (50x faster)
/// - Single data transfer via JSI (vs multiple bridge crossings)
/// 
/// Input format: MessagePack-encoded array of RawExecutionStep
/// Returns true on success, false on error
/// Caller must free proof_out and vk_out using bb_free_buffer
#[no_mangle]
pub extern "C" fn bb_acir_prove_aztec_client_v2(
    raw_steps_ptr: *const c_uchar,
    raw_steps_len: usize,
    proof_out: *mut *mut c_uchar,
    proof_len_out: *mut usize,
    vk_out: *mut *mut c_uchar,
    vk_len_out: *mut usize,
) -> bool {
    // Validate pointers
    if raw_steps_ptr.is_null() || proof_out.is_null() || vk_out.is_null() 
        || proof_len_out.is_null() || vk_len_out.is_null() {
        eprintln!("[bb_acir_prove_aztec_client_v2] ERROR: Null pointer passed");
        return false;
    }
    
    println!(
        "[bb_acir_prove_aztec_client_v2] 🚀 Called with {} bytes (OPTIMIZED PATH!)",
        raw_steps_len
    );
    
    // Create slice from raw pointer (zero-copy!)
    let raw_steps_msgpack = unsafe { slice::from_raw_parts(raw_steps_ptr, raw_steps_len) };
    
    // Call the optimized processing + proving function
    let result = std::panic::catch_unwind(|| {
        witness_processing::process_and_prove(raw_steps_msgpack, rs_acir_prove_aztec_client)
    });
    
    match result {
        Ok(Ok((proof, vk))) => {
            // println!(
            //     "[bb_acir_prove_aztec_client_v2] ✅ Success! Proof: {} bytes, VK: {} bytes",
            //     proof.len(),
            //     vk.len()
            // );
            
            // Allocate and return proof
            let proof_box = proof.into_boxed_slice();
            unsafe {
                *proof_len_out = proof_box.len();
                *proof_out = Box::into_raw(proof_box) as *mut c_uchar;
            }
            
            // Allocate and return vk
            let vk_box = vk.into_boxed_slice();
            unsafe {
                *vk_len_out = vk_box.len();
                *vk_out = Box::into_raw(vk_box) as *mut c_uchar;
            }
            
            true
        }
        Ok(Err(e)) => {
            eprintln!("[bb_acir_prove_aztec_client_v2] ERROR: Processing failed: {}", e);
            false
        }
        Err(e) => {
            eprintln!("[bb_acir_prove_aztec_client_v2] ERROR: Panic: {:?}", e);
            false
        }
    }
}

/// Free buffers allocated by bb_acir_prove_aztec_client (and v2)
#[no_mangle]
pub extern "C" fn bb_free_buffer(ptr: *mut c_uchar, len: usize) {
    if !ptr.is_null() && len > 0 {
        unsafe {
            let _ = Box::from_raw(slice::from_raw_parts_mut(ptr, len));
        }
    }
}

// ============================================================================
// C ABI exports for JSI (zero-copy ArrayBuffer bridge)
// ============================================================================

// ========== Pedersen ==========

#[no_mangle]
pub extern "C" fn bb_pedersen_commit(
    inputs_ptr: *const c_uchar,
    inputs_len: usize,
    hash_index: u32,
    out: *mut c_uchar,
) -> bool {
    if inputs_ptr.is_null() || out.is_null() {
        return false;
    }
    let inputs = unsafe { slice::from_raw_parts(inputs_ptr, inputs_len) };
    let result = pedersen_commit_swift(inputs, hash_index);
    if result.len() != 64 {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(result.as_ptr(), out, 64);
    }
    true
}

#[no_mangle]
pub extern "C" fn bb_pedersen_hash(
    inputs_ptr: *const c_uchar,
    inputs_len: usize,
    hash_index: u32,
    out: *mut c_uchar,
) -> bool {
    if inputs_ptr.is_null() || out.is_null() {
        return false;
    }
    let inputs = unsafe { slice::from_raw_parts(inputs_ptr, inputs_len) };
    let result = pedersen_hash_swift(inputs, hash_index);
    if result.len() != 32 {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(result.as_ptr(), out, 32);
    }
    true
}

#[no_mangle]
pub extern "C" fn bb_pedersen_hashes(
    inputs_ptr: *const c_uchar,
    inputs_len: usize,
    hash_index: u32,
    out_ptr: *mut *mut c_uchar,
    out_len: *mut usize,
) -> bool {
    if inputs_ptr.is_null() || out_ptr.is_null() || out_len.is_null() {
        return false;
    }
    let inputs = unsafe { slice::from_raw_parts(inputs_ptr, inputs_len) };
    let result = pedersen_hashes_swift(inputs, hash_index);
    if result.is_empty() {
        return false;
    }
    let result_box = result.into_boxed_slice();
    unsafe {
        *out_len = result_box.len();
        *out_ptr = Box::into_raw(result_box) as *mut c_uchar;
    }
    true
}

#[no_mangle]
pub extern "C" fn bb_pedersen_hash_buffer(
    inputs_ptr: *const c_uchar,
    inputs_len: usize,
    hash_index: u32,
    out: *mut c_uchar,
) -> bool {
    if inputs_ptr.is_null() || out.is_null() {
        return false;
    }
    let inputs = unsafe { slice::from_raw_parts(inputs_ptr, inputs_len) };
    let result = pedersen_hash_buffer_swift(inputs, hash_index);
    if result.len() != 32 {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(result.as_ptr(), out, 32);
    }
    true
}

// ========== Poseidon2 ==========

#[no_mangle]
pub extern "C" fn bb_poseidon2_hash(
    inputs_ptr: *const c_uchar,
    inputs_len: usize,
    out: *mut c_uchar,
) -> bool {
    if inputs_ptr.is_null() || out.is_null() {
        return false;
    }
    let inputs = unsafe { slice::from_raw_parts(inputs_ptr, inputs_len) };
    let result = poseidon2_hash_swift(inputs);
    if result.len() != 32 {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(result.as_ptr(), out, 32);
    }
    true
}

#[no_mangle]
pub extern "C" fn bb_poseidon2_hashes(
    inputs_ptr: *const c_uchar,
    inputs_len: usize,
    out_ptr: *mut *mut c_uchar,
    out_len: *mut usize,
) -> bool {
    if inputs_ptr.is_null() || out_ptr.is_null() || out_len.is_null() {
        return false;
    }
    let inputs = unsafe { slice::from_raw_parts(inputs_ptr, inputs_len) };
    let result = poseidon2_hashes_swift(inputs);
    if result.is_empty() {
        return false;
    }
    let result_box = result.into_boxed_slice();
    unsafe {
        *out_len = result_box.len();
        *out_ptr = Box::into_raw(result_box) as *mut c_uchar;
    }
    true
}

#[no_mangle]
pub extern "C" fn bb_poseidon2_permutation(
    inputs_ptr: *const c_uchar,
    inputs_len: usize,
    out_ptr: *mut *mut c_uchar,
    out_len: *mut usize,
) -> bool {
    if inputs_ptr.is_null() || out_ptr.is_null() || out_len.is_null() {
        return false;
    }
    let inputs = unsafe { slice::from_raw_parts(inputs_ptr, inputs_len) };
    let result = poseidon2_permutation_swift(inputs);
    if result.is_empty() {
        return false;
    }
    let result_box = result.into_boxed_slice();
    unsafe {
        *out_len = result_box.len();
        *out_ptr = Box::into_raw(result_box) as *mut c_uchar;
    }
    true
}

// ========== Blake2s ==========

#[no_mangle]
pub extern "C" fn bb_blake2s(
    inputs_ptr: *const c_uchar,
    inputs_len: usize,
    out: *mut c_uchar,
) -> bool {
    if inputs_ptr.is_null() || out.is_null() {
        return false;
    }
    let inputs = unsafe { slice::from_raw_parts(inputs_ptr, inputs_len) };
    let result = blake2s_swift(inputs);
    if result.len() != 32 {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(result.as_ptr(), out, 32);
    }
    true
}

#[no_mangle]
pub extern "C" fn bb_blake2s_to_field(
    inputs_ptr: *const c_uchar,
    inputs_len: usize,
    out: *mut c_uchar,
) -> bool {
    if inputs_ptr.is_null() || out.is_null() {
        return false;
    }
    let inputs = unsafe { slice::from_raw_parts(inputs_ptr, inputs_len) };
    let result = blake2s_to_field_swift(inputs);
    if result.len() != 32 {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(result.as_ptr(), out, 32);
    }
    true
}

// ========== AES ==========

#[no_mangle]
pub extern "C" fn bb_aes_encrypt_buffer_cbc(
    input_ptr: *const c_uchar,
    input_len: usize,
    iv_ptr: *const c_uchar,
    iv_len: usize,
    key_ptr: *const c_uchar,
    key_len: usize,
    out_ptr: *mut *mut c_uchar,
    out_len: *mut usize,
) -> bool {
    if input_ptr.is_null() || iv_ptr.is_null() || key_ptr.is_null() 
        || out_ptr.is_null() || out_len.is_null() {
        return false;
    }
    // Validate IV and key sizes
    if iv_len != 16 || key_len != 16 {
        eprintln!("[bb_aes_encrypt_buffer_cbc] ERROR: Invalid IV or key size (expected 16 bytes each)");
        return false;
    }
    let input = unsafe { slice::from_raw_parts(input_ptr, input_len) };
    let iv = unsafe { slice::from_raw_parts(iv_ptr, 16) };
    let key = unsafe { slice::from_raw_parts(key_ptr, 16) };
    let result = aes_encrypt_buffer_cbc_swift(input, iv, key);
    if result.is_empty() {
        return false;
    }
    let result_box = result.into_boxed_slice();
    unsafe {
        *out_len = result_box.len();
        *out_ptr = Box::into_raw(result_box) as *mut c_uchar;
    }
    true
}

#[no_mangle]
pub extern "C" fn bb_aes_decrypt_buffer_cbc(
    input_ptr: *const c_uchar,
    input_len: usize,
    iv_ptr: *const c_uchar,
    iv_len: usize,
    key_ptr: *const c_uchar,
    key_len: usize,
    out_ptr: *mut *mut c_uchar,
    out_len: *mut usize,
) -> bool {
    if input_ptr.is_null() || iv_ptr.is_null() || key_ptr.is_null() 
        || out_ptr.is_null() || out_len.is_null() {
        return false;
    }
    // Validate IV and key sizes
    if iv_len != 16 || key_len != 16 {
        eprintln!("[bb_aes_decrypt_buffer_cbc] ERROR: Invalid IV or key size (expected 16 bytes each)");
        return false;
    }
    let input = unsafe { slice::from_raw_parts(input_ptr, input_len) };
    let iv = unsafe { slice::from_raw_parts(iv_ptr, 16) };
    let key = unsafe { slice::from_raw_parts(key_ptr, 16) };
    let result = aes_decrypt_buffer_cbc_swift(input, iv, key);
    if result.is_empty() {
        return false;
    }
    let result_box = result.into_boxed_slice();
    unsafe {
        *out_len = result_box.len();
        *out_ptr = Box::into_raw(result_box) as *mut c_uchar;
    }
    true
}

// ========== BN254 ==========

#[no_mangle]
pub extern "C" fn bb_bn254_fr_sqrt(
    fr_ptr: *const c_uchar,
    fr_len: usize,
    out: *mut c_uchar,
) -> bool {
    if fr_ptr.is_null() || out.is_null() {
        return false;
    }
    if fr_len != 32 {
        eprintln!("[bb_bn254_fr_sqrt] ERROR: Invalid Fr size (expected 32 bytes)");
        return false;
    }
    let fr_buf = unsafe { slice::from_raw_parts(fr_ptr, 32) };
    let result = bn254_fr_sqrt_swift(fr_buf);
    if result.is_empty() {
        return false;
    }
    // Output format: 1 byte is_sqrt + 32 bytes sqrt (or zeros if no sqrt)
    unsafe {
        std::ptr::copy_nonoverlapping(result.as_ptr(), out, 33);
    }
    true
}

// ========== Grumpkin ECC ==========

#[no_mangle]
pub extern "C" fn bb_ecc_grumpkin_mul(
    point_ptr: *const c_uchar,
    point_len: usize,
    scalar_ptr: *const c_uchar,
    scalar_len: usize,
    out: *mut c_uchar,
) -> bool {
    if point_ptr.is_null() || scalar_ptr.is_null() || out.is_null() {
        return false;
    }
    if point_len != 64 || scalar_len != 32 {
        eprintln!("[bb_ecc_grumpkin_mul] ERROR: Invalid sizes (expected point=64, scalar=32)");
        return false;
    }
    let point_buf = unsafe { slice::from_raw_parts(point_ptr, 64) };
    let scalar_buf = unsafe { slice::from_raw_parts(scalar_ptr, 32) };
    let result = ecc_grumpkin_mul_swift(point_buf, scalar_buf);
    if result.len() != 64 {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(result.as_ptr(), out, 64);
    }
    true
}

#[no_mangle]
pub extern "C" fn bb_ecc_grumpkin_add(
    point_a_ptr: *const c_uchar,
    point_a_len: usize,
    point_b_ptr: *const c_uchar,
    point_b_len: usize,
    out: *mut c_uchar,
) -> bool {
    if point_a_ptr.is_null() || point_b_ptr.is_null() || out.is_null() {
        return false;
    }
    if point_a_len != 64 || point_b_len != 64 {
        eprintln!("[bb_ecc_grumpkin_add] ERROR: Invalid sizes (expected 64 bytes each)");
        return false;
    }
    let point_a_buf = unsafe { slice::from_raw_parts(point_a_ptr, 64) };
    let point_b_buf = unsafe { slice::from_raw_parts(point_b_ptr, 64) };
    let result = ecc_grumpkin_add_swift(point_a_buf, point_b_buf);
    if result.len() != 64 {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(result.as_ptr(), out, 64);
    }
    true
}

#[no_mangle]
pub extern "C" fn bb_ecc_grumpkin_batch_mul(
    points_ptr: *const c_uchar,
    points_len: usize,
    scalar_ptr: *const c_uchar,
    num_points: u32,
    out_ptr: *mut *mut c_uchar,
    out_len: *mut usize,
) -> bool {
    if points_ptr.is_null() || scalar_ptr.is_null() || out_ptr.is_null() || out_len.is_null() {
        return false;
    }
    let points_buf = unsafe { slice::from_raw_parts(points_ptr, points_len) };
    let scalar_buf = unsafe { slice::from_raw_parts(scalar_ptr, 32) };
    let result = ecc_grumpkin_batch_mul_swift(points_buf, scalar_buf, num_points);
    if result.is_empty() {
        return false;
    }
    let result_box = result.into_boxed_slice();
    unsafe {
        *out_len = result_box.len();
        *out_ptr = Box::into_raw(result_box) as *mut c_uchar;
    }
    true
}

#[no_mangle]
pub extern "C" fn bb_ecc_grumpkin_get_random_scalar_mod_circuit_modulus(
    out: *mut c_uchar,
) -> bool {
    if out.is_null() {
        return false;
    }
    let result = ecc_grumpkin_get_random_scalar_mod_circuit_modulus_swift();
    if result.len() != 32 {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(result.as_ptr(), out, 32);
    }
    true
}

#[no_mangle]
pub extern "C" fn bb_ecc_grumpkin_reduce512_buffer_mod_circuit_modulus(
    input_ptr: *const c_uchar,
    input_len: usize,
    out: *mut c_uchar,
) -> bool {
    if input_ptr.is_null() || out.is_null() {
        return false;
    }
    if input_len != 64 {
        eprintln!("[bb_ecc_grumpkin_reduce512_buffer_mod_circuit_modulus] ERROR: Invalid size (expected 64 bytes)");
        return false;
    }
    let input = unsafe { slice::from_raw_parts(input_ptr, 64) };
    let result = ecc_grumpkin_reduce512_buffer_mod_circuit_modulus_swift(input);
    if result.len() != 32 {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(result.as_ptr(), out, 32);
    }
    true
}

// ========== ECDSA ==========

#[no_mangle]
pub extern "C" fn bb_ecdsa_compute_public_key(
    private_key_ptr: *const c_uchar,
    private_key_len: usize,
    out: *mut c_uchar,
) -> bool {
    if private_key_ptr.is_null() || out.is_null() {
        return false;
    }
    if private_key_len != 32 {
        eprintln!("[bb_ecdsa_compute_public_key] ERROR: Invalid private key size (expected 32 bytes)");
        return false;
    }
    let private_key = unsafe { slice::from_raw_parts(private_key_ptr, 32) };
    let result = ecdsa_compute_public_key_swift(private_key);
    if result.len() != 64 {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(result.as_ptr(), out, 64);
    }
    true
}

#[no_mangle]
pub extern "C" fn bb_ecdsa_construct_signature(
    message_ptr: *const c_uchar,
    message_len: usize,
    private_key_ptr: *const c_uchar,
    private_key_len: usize,
    out: *mut c_uchar,
) -> bool {
    if message_ptr.is_null() || private_key_ptr.is_null() || out.is_null() {
        return false;
    }
    if private_key_len != 32 {
        eprintln!("[bb_ecdsa_construct_signature] ERROR: Invalid private key size (expected 32 bytes)");
        return false;
    }
    let message = unsafe { slice::from_raw_parts(message_ptr, message_len) };
    let private_key = unsafe { slice::from_raw_parts(private_key_ptr, 32) };
    let result = ecdsa_construct_signature_swift(message, private_key);
    if result.len() != 65 {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(result.as_ptr(), out, 65);
    }
    true
}

#[no_mangle]
pub extern "C" fn bb_ecdsa_recover_public_key_from_signature(
    message_ptr: *const c_uchar,
    message_len: usize,
    signature_ptr: *const c_uchar,
    signature_len: usize,
    out: *mut c_uchar,
) -> bool {
    if message_ptr.is_null() || signature_ptr.is_null() || out.is_null() {
        return false;
    }
    if signature_len != 65 {
        eprintln!("[bb_ecdsa_recover_public_key_from_signature] ERROR: Invalid signature size (expected 65 bytes: r+s+v)");
        return false;
    }
    let message = unsafe { slice::from_raw_parts(message_ptr, message_len) };
    let signature = unsafe { slice::from_raw_parts(signature_ptr, 65) };
    
    // Split signature into r (32), s (32), v (1)
    let sig_r = &signature[0..32];
    let sig_s = &signature[32..64];
    let sig_v = signature[64];
    
    let result = ecdsa_recover_public_key_from_signature_swift(message, sig_r, sig_s, sig_v);
    if result.len() != 64 {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(result.as_ptr(), out, 64);
    }
    true
}

#[no_mangle]
pub extern "C" fn bb_ecdsa_verify_signature(
    message_ptr: *const c_uchar,
    message_len: usize,
    public_key_ptr: *const c_uchar,
    public_key_len: usize,
    signature_ptr: *const c_uchar,
    signature_len: usize,
) -> bool {
    if message_ptr.is_null() || public_key_ptr.is_null() || signature_ptr.is_null() {
        return false;
    }
    if public_key_len != 64 {
        eprintln!("[bb_ecdsa_verify_signature] ERROR: Invalid public key size (expected 64 bytes)");
        return false;
    }
    if signature_len != 65 {
        eprintln!("[bb_ecdsa_verify_signature] ERROR: Invalid signature size (expected 65 bytes: r+s+v)");
        return false;
    }
    let message = unsafe { slice::from_raw_parts(message_ptr, message_len) };
    let public_key = unsafe { slice::from_raw_parts(public_key_ptr, 64) };
    let signature = unsafe { slice::from_raw_parts(signature_ptr, 65) };
    
    // Split signature into r (32), s (32), v (1)
    let sig_r = &signature[0..32];
    let sig_s = &signature[32..64];
    let sig_v = signature[64];
    
    ecdsa_verify_signature_swift(message, public_key, sig_r, sig_s, sig_v)
}

// ========== Schnorr ==========

#[no_mangle]
pub extern "C" fn bb_schnorr_compute_public_key(
    private_key_ptr: *const c_uchar,
    private_key_len: usize,
    out: *mut c_uchar,
) -> bool {
    if private_key_ptr.is_null() || out.is_null() {
        return false;
    }
    if private_key_len != 32 {
        eprintln!("[bb_schnorr_compute_public_key] ERROR: Invalid private key size (expected 32 bytes)");
        return false;
    }
    let private_key = unsafe { slice::from_raw_parts(private_key_ptr, 32) };
    let result = schnorr_compute_public_key_swift(private_key);
    if result.len() != 64 {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(result.as_ptr(), out, 64);
    }
    true
}

#[no_mangle]
pub extern "C" fn bb_schnorr_construct_signature(
    message_ptr: *const c_uchar,
    message_len: usize,
    private_key_ptr: *const c_uchar,
    private_key_len: usize,
    out_ptr: *mut *mut c_uchar,
    out_len: *mut usize,
) -> bool {
    if message_ptr.is_null() || private_key_ptr.is_null() || out_ptr.is_null() || out_len.is_null() {
        return false;
    }
    if private_key_len != 32 {
        eprintln!("[bb_schnorr_construct_signature] ERROR: Invalid private key size (expected 32 bytes)");
        return false;
    }
    let message = unsafe { slice::from_raw_parts(message_ptr, message_len) };
    let private_key = unsafe { slice::from_raw_parts(private_key_ptr, 32) };
    let result = schnorr_construct_signature_swift(message, private_key);
    if result.len() != 64 {
        return false;
    }
    let result_box = result.into_boxed_slice();
    unsafe {
        *out_len = result_box.len();
        *out_ptr = Box::into_raw(result_box) as *mut c_uchar;
    }
    true
}

#[no_mangle]
pub extern "C" fn bb_schnorr_verify_signature(
    message_ptr: *const c_uchar,
    message_len: usize,
    public_key_ptr: *const c_uchar,
    public_key_len: usize,
    signature_ptr: *const c_uchar,
    signature_len: usize,
) -> bool {
    if message_ptr.is_null() || public_key_ptr.is_null() || signature_ptr.is_null() {
        return false;
    }
    if public_key_len != 64 {
        eprintln!("[bb_schnorr_verify_signature] ERROR: Invalid public key size (expected 64 bytes)");
        return false;
    }
    if signature_len != 64 {
        eprintln!("[bb_schnorr_verify_signature] ERROR: Invalid signature size (expected 64 bytes: s+e)");
        return false;
    }
    let message = unsafe { slice::from_raw_parts(message_ptr, message_len) };
    let public_key = unsafe { slice::from_raw_parts(public_key_ptr, 64) };
    let signature = unsafe { slice::from_raw_parts(signature_ptr, 64) };
    
    // Split signature into s (32), e (32)
    let sig_s = &signature[0..32];
    let sig_e = &signature[32..64];
    
    schnorr_verify_signature_swift(message, public_key, sig_s, sig_e)
}

// ========== Secp256k1 ECC ==========

#[no_mangle]
pub extern "C" fn bb_ecc_secp256k1_mul(
    point_ptr: *const c_uchar,
    point_len: usize,
    scalar_ptr: *const c_uchar,
    scalar_len: usize,
    out: *mut c_uchar,
) -> bool {
    if point_ptr.is_null() || scalar_ptr.is_null() || out.is_null() {
        return false;
    }
    if point_len != 64 || scalar_len != 32 {
        eprintln!("[bb_ecc_secp256k1_mul] ERROR: Invalid sizes (expected point=64, scalar=32)");
        return false;
    }
    let point_buf = unsafe { slice::from_raw_parts(point_ptr, 64) };
    let scalar_buf = unsafe { slice::from_raw_parts(scalar_ptr, 32) };
    let result = ecc_secp256k1_mul_swift(point_buf, scalar_buf);
    if result.len() != 64 {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(result.as_ptr(), out, 64);
    }
    true
}

#[no_mangle]
pub extern "C" fn bb_ecc_secp256k1_get_random_scalar_mod_circuit_modulus(
    out: *mut c_uchar,
) -> bool {
    if out.is_null() {
        return false;
    }
    let result = ecc_secp256k1_get_random_scalar_mod_circuit_modulus_swift();
    if result.len() != 32 {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(result.as_ptr(), out, 32);
    }
    true
}

#[no_mangle]
pub extern "C" fn bb_ecc_secp256k1_reduce512_buffer_mod_circuit_modulus(
    input_ptr: *const c_uchar,
    input_len: usize,
    out: *mut c_uchar,
) -> bool {
    if input_ptr.is_null() || out.is_null() {
        return false;
    }
    if input_len != 64 {
        eprintln!("[bb_ecc_secp256k1_reduce512_buffer_mod_circuit_modulus] ERROR: Invalid size (expected 64 bytes)");
        return false;
    }
    let input = unsafe { slice::from_raw_parts(input_ptr, 64) };
    let result = ecc_secp256k1_reduce512_buffer_mod_circuit_modulus_swift(input);
    if result.len() != 32 {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(result.as_ptr(), out, 32);
    }
    true
}

// ========== SRS Initialization ==========

/// Initialize BN254 SRS (Common Reference String)
#[no_mangle]
pub extern "C" fn bb_srs_init_srs(
    points_ptr: *const c_uchar,
    points_len: usize,
    num_points: u32,
    g2_point_ptr: *const c_uchar,
    g2_point_len: usize,
) -> bool {
    if points_ptr.is_null() || g2_point_ptr.is_null() {
        eprintln!("[bb_srs_init_srs] ERROR: Null pointer");
        return false;
    }
    
    let result = std::panic::catch_unwind(|| {
        let points_buf = unsafe { slice::from_raw_parts(points_ptr, points_len) };
        let g2_point_buf = unsafe { slice::from_raw_parts(g2_point_ptr, g2_point_len) };
        unsafe {
            init_srs(points_buf, num_points, g2_point_buf);
        }
    });
    
    match result {
        Ok(_) => true,
        Err(e) => {
            eprintln!("[bb_srs_init_srs] ERROR: Panicked: {:?}", e);
            false
        }
    }
}

/// Initialize Grumpkin SRS
#[no_mangle]
pub extern "C" fn bb_srs_init_grumpkin_srs(
    points_ptr: *const c_uchar,
    points_len: usize,
    num_points: u32,
) -> bool {
    if points_ptr.is_null() {
        eprintln!("[bb_srs_init_grumpkin_srs] ERROR: Null pointer");
        return false;
    }
    
    let result = std::panic::catch_unwind(|| {
        let points_buf = unsafe { slice::from_raw_parts(points_ptr, points_len) };
        unsafe {
            init_grumpkin_srs(points_buf, num_points);
        }
    });
    
    match result {
        Ok(_) => true,
        Err(e) => {
            eprintln!("[bb_srs_init_grumpkin_srs] ERROR: Panicked: {:?}", e);
            false
        }
    }
}

/// Initialize BN254 SRS from bundled .local file (C FFI for JSI)
#[no_mangle]
pub extern "C" fn bb_srs_init_srs_from_bundle(
    path_ptr: *const std::os::raw::c_char,
    num_points: u32,
) -> bool {
    if path_ptr.is_null() {
        eprintln!("[bb_srs_init_srs_from_bundle] ERROR: Null path pointer");
        return false;
    }
    
    let result = std::panic::catch_unwind(|| {
        let path_cstr = unsafe { std::ffi::CStr::from_ptr(path_ptr) };
        let path = path_cstr.to_str()
            .expect("Failed to convert path to UTF-8");
        
        local_srs::init_srs_from_bundle(path, num_points)
    });
    
    match result {
        Ok(Ok(())) => true,
        Ok(Err(e)) => {
            eprintln!("[bb_srs_init_srs_from_bundle] ERROR: {}", e);
            false
        }
        Err(e) => {
            eprintln!("[bb_srs_init_srs_from_bundle] ERROR: Panicked: {:?}", e);
            false
        }
    }
}

/// Initialize Grumpkin SRS from bundled .local file (C FFI for JSI)
#[no_mangle]
pub extern "C" fn bb_srs_init_grumpkin_srs_from_bundle(
    path_ptr: *const std::os::raw::c_char,
    num_points: u32,
) -> bool {
    if path_ptr.is_null() {
        eprintln!("[bb_srs_init_grumpkin_srs_from_bundle] ERROR: Null path pointer");
        return false;
    }
    
    let result = std::panic::catch_unwind(|| {
        let path_cstr = unsafe { std::ffi::CStr::from_ptr(path_ptr) };
        let path = path_cstr.to_str()
            .expect("Failed to convert path to UTF-8");
        
        local_srs::init_grumpkin_srs_from_bundle(path, num_points)
    });
    
    match result {
        Ok(Ok(())) => true,
        Ok(Err(e)) => {
            eprintln!("[bb_srs_init_grumpkin_srs_from_bundle] ERROR: {}", e);
            false
        }
        Err(e) => {
            eprintln!("[bb_srs_init_grumpkin_srs_from_bundle] ERROR: Panicked: {:?}", e);
            false
        }
    }
}

/// Get gate count for Aztec client circuit
#[no_mangle]
pub extern "C" fn bb_acir_gates_aztec_client(
    ivc_inputs_ptr: *const c_uchar,
    ivc_inputs_len: usize,
    gates_out: *mut *mut c_uchar,
    gates_len_out: *mut usize,
) -> bool {
    if ivc_inputs_ptr.is_null() || gates_out.is_null() || gates_len_out.is_null() {
        eprintln!("[bb_acir_gates_aztec_client] ERROR: Null pointer");
        return false;
    }
    
    let ivc_inputs = unsafe { slice::from_raw_parts(ivc_inputs_ptr, ivc_inputs_len) };
    
    let result = std::panic::catch_unwind(|| {
        unsafe { rs_acir_gates_aztec_client(ivc_inputs) }
    });
    
    match result {
        Ok(gates) => {
            let gates_vec = gates.into_boxed_slice();
            let gates_len = gates_vec.len();
            let gates_ptr = Box::into_raw(gates_vec) as *mut c_uchar;
            
            unsafe {
                *gates_out = gates_ptr;
                *gates_len_out = gates_len;
            }
            true
        }
        Err(e) => {
            eprintln!("[bb_acir_gates_aztec_client] ERROR: Panicked: {:?}", e);
            false
        }
    }
}

/// Convert verification key to field elements (Mega Honk)
/// Returns a vector with 4-byte length prefix followed by Fr elements (32 bytes each)
#[no_mangle]
pub extern "C" fn bb_acir_vk_as_fields_mega_honk(
    vk_ptr: *const c_uchar,
    vk_len: usize,
    out_ptr: *mut *mut c_uchar,
    out_len: *mut usize,
) -> bool {
    if vk_ptr.is_null() || out_ptr.is_null() || out_len.is_null() {
        eprintln!("[bb_acir_vk_as_fields_mega_honk] ERROR: Null pointer");
        return false;
    }
    
    let vk_buf = unsafe { slice::from_raw_parts(vk_ptr, vk_len) };
    
    let result = std::panic::catch_unwind(|| {
        acir_vk_as_fields_mega_honk_swift(vk_buf)
    });
    
    match result {
        Ok(fields_buf) => {
            // fields_buf already has 4-byte length prefix + Fr elements
            let result_vec = fields_buf.into_boxed_slice();
            let result_len = result_vec.len();
            let result_ptr = Box::into_raw(result_vec) as *mut c_uchar;
            
            unsafe {
                *out_ptr = result_ptr;
                *out_len = result_len;
            }
            true
        }
        Err(e) => {
            eprintln!("[bb_acir_vk_as_fields_mega_honk] ERROR: Panicked: {:?}", e);
            false
        }
    }
}
