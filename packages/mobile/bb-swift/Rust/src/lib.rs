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

#[swift_bridge::bridge]
mod ffi {
    extern "Rust" {
        type Fr;
        type Point;
        type ProofAndVk;

        // ACIR - only acir_vk_as_fields_mega_honk
        fn acir_vk_as_fields_mega_honk_swift(vk_buf: &[u8]) -> Vec<u8>;
        fn acir_prove_aztec_client_swift(ivc_inputs_buf: &[u8]) -> ProofAndVk;
        fn acir_verify_aztec_client_swift(proof_buf: &[u8], vk_buf: &[u8]) -> bool;
        fn acir_gates_aztec_client_swift(ivc_inputs_buf: &[u8]) -> Vec<u8>;

        #[swift_bridge(associated_to = ProofAndVk)]
        fn proof(self: &ProofAndVk) -> Vec<u8>;
        
        #[swift_bridge(associated_to = ProofAndVk)]
        fn vk(self: &ProofAndVk) -> Vec<u8>;
        
        // AES
        fn aes_encrypt_buffer_cbc_swift(input: &[u8], iv: &[u8], key: &[u8]) -> Vec<u8>;
        fn aes_decrypt_buffer_cbc_swift(input: &[u8], iv: &[u8], key: &[u8]) -> Vec<u8>;

        // Blake2s
        fn blake2s_swift(inputs: &[u8]) -> Vec<u8>;
        fn blake2s_to_field_swift(inputs: &[u8]) -> Vec<u8>;

        // BN254 Field Operations
        fn bn254_fr_sqrt_swift(fr_buf: &[u8]) -> Vec<u8>;

        // ECDSA secp256k1
        fn ecdsa_compute_public_key_swift(private_key: &[u8]) -> Vec<u8>;
        fn ecdsa_construct_signature_swift(message: &[u8], private_key: &[u8]) -> Vec<u8>;
        fn ecdsa_recover_public_key_from_signature_swift(message: &[u8], sig_r: &[u8], sig_s: &[u8], sig_v: u8) -> Vec<u8>;
        fn ecdsa_verify_signature_swift(message: &[u8], public_key: &[u8], sig_r: &[u8], sig_s: &[u8], sig_v: u8) -> bool;

        // ECDSA secp256r1
        fn ecdsa_r_compute_public_key_swift(private_key: &[u8]) -> Vec<u8>;
        fn ecdsa_r_construct_signature_swift(message: &[u8], private_key: &[u8]) -> Vec<u8>;
        fn ecdsa_r_recover_public_key_from_signature_swift(message: &[u8], sig_r: &[u8], sig_s: &[u8], sig_v: u8) -> Vec<u8>;
        fn ecdsa_r_verify_signature_swift(message: &[u8], public_key: &[u8], sig_r: &[u8], sig_s: &[u8], sig_v: u8) -> bool;

        // Grumpkin
        fn ecc_grumpkin_mul_swift(point_buf: &[u8], scalar_buf: &[u8]) -> Vec<u8>;
        fn ecc_grumpkin_add_swift(point_a_buf: &[u8], point_b_buf: &[u8]) -> Vec<u8>;
        fn ecc_grumpkin_batch_mul_swift(points_buf: &[u8], scalar_buf: &[u8], num_points: u32) -> Vec<u8>;
        fn ecc_grumpkin_get_random_scalar_mod_circuit_modulus_swift() -> Vec<u8>;
        fn ecc_grumpkin_reduce512_buffer_mod_circuit_modulus_swift(input: &[u8]) -> Vec<u8>;

        // Pedersen
        fn pedersen_commit_swift(inputs: &[u8], hash_index: u32) -> Vec<u8>;
        fn pedersen_hash_swift(inputs: &[u8], hash_index: u32) -> Vec<u8>;
        fn pedersen_hashes_swift(inputs: &[u8], hash_index: u32) -> Vec<u8>;
        fn pedersen_hash_buffer_swift(inputs: &[u8], hash_index: u32) -> Vec<u8>;

        // Poseidon2
        fn poseidon2_hash_swift(inputs: &[u8]) -> Vec<u8>;
        fn poseidon2_hashes_swift(inputs: &[u8]) -> Vec<u8>;
        fn poseidon2_permutation_swift(inputs: &[u8]) -> Vec<u8>;

        // Schnorr
        fn schnorr_compute_public_key_swift(private_key: &[u8]) -> Vec<u8>;
        fn schnorr_construct_signature_swift(message: &[u8], private_key: &[u8]) -> Vec<u8>;
        fn schnorr_verify_signature_swift(message: &[u8], public_key: &[u8], sig_s: &[u8], sig_e: &[u8]) -> bool;
        fn schnorr_multisig_create_multisig_public_key_swift(public_key: &[u8]) -> Vec<u8>;

        // Secp256k1
        fn ecc_secp256k1_mul_swift(point_buf: &[u8], scalar_buf: &[u8]) -> Vec<u8>;
        fn ecc_secp256k1_get_random_scalar_mod_circuit_modulus_swift() -> Vec<u8>;
        fn ecc_secp256k1_reduce512_buffer_mod_circuit_modulus_swift(input: &[u8]) -> Vec<u8>;

        // SRS initialization
        fn srs_init_srs_swift(points_buf: &[u8], num_points: u32, g2_point_buf: &[u8]);
        fn srs_init_grumpkin_srs_swift(points_buf: &[u8], num_points: u32);
    }
}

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
pub fn acir_vk_as_fields_mega_honk_swift(vk_buf: &[u8]) -> Vec<u8> {
    unsafe { acir_vk_as_fields_mega_honk(vk_buf) }
}

pub fn acir_prove_aztec_client_swift(ivc_inputs_buf: &[u8]) -> ProofAndVk {
    let (proof, vk) = unsafe { rs_acir_prove_aztec_client(ivc_inputs_buf) };
    ProofAndVk { proof, vk }
}

pub fn acir_verify_aztec_client_swift(proof_buf: &[u8], vk_buf: &[u8]) -> bool {
    unsafe { rs_acir_verify_aztec_client(proof_buf, vk_buf) }
}

pub fn acir_gates_aztec_client_swift(ivc_inputs_buf: &[u8]) -> Vec<u8> {
    unsafe { rs_acir_gates_aztec_client(ivc_inputs_buf) }
}

// AES
pub fn aes_encrypt_buffer_cbc_swift(input: &[u8], iv: &[u8], key: &[u8]) -> Vec<u8> {
    if iv.len() != 16 || key.len() != 16 {
        return vec![];
    }
    let iv_array: [u8; 16] = iv.try_into().unwrap_or([0; 16]);
    let key_array: [u8; 16] = key.try_into().unwrap_or([0; 16]);
    
    let result = unsafe { aes_encrypt_buffer_cbc(input, &iv_array, &key_array) };
    result.to_vec()
}

pub fn aes_decrypt_buffer_cbc_swift(input: &[u8], iv: &[u8], key: &[u8]) -> Vec<u8> {
    if iv.len() != 16 || key.len() != 16 {
        return vec![];
    }
    let iv_array: [u8; 16] = iv.try_into().unwrap_or([0; 16]);
    let key_array: [u8; 16] = key.try_into().unwrap_or([0; 16]);
    
    let result = unsafe { aes_decrypt_buffer_cbc(input, &iv_array, &key_array) };
    result.to_vec()
}

// Blake2s
pub fn blake2s_swift(inputs: &[u8]) -> Vec<u8> {
    blake2s(inputs).to_vec()
}

pub fn blake2s_to_field_swift(inputs: &[u8]) -> Vec<u8> {
    blake2s_to_field(inputs).to_buffer()
}

// BN254 Field Operations
pub fn bn254_fr_sqrt_swift(fr_buf: &[u8]) -> Vec<u8> {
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
pub fn ecdsa_compute_public_key_swift(private_key: &[u8]) -> Vec<u8> {
    if private_key.len() != 32 {
        return vec![];
    }
    let key_array: [u8; 32] = private_key.try_into().unwrap_or([0; 32]);
    let result = unsafe { ecdsa__compute_public_key(&key_array) };
    result.to_vec()
}

pub fn ecdsa_construct_signature_swift(message: &[u8], private_key: &[u8]) -> Vec<u8> {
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

pub fn ecdsa_recover_public_key_from_signature_swift(message: &[u8], sig_r: &[u8], sig_s: &[u8], sig_v: u8) -> Vec<u8> {
    if sig_r.len() != 32 || sig_s.len() != 32 {
        return vec![];
    }
    let r_array: [u8; 32] = sig_r.try_into().unwrap_or([0; 32]);
    let s_array: [u8; 32] = sig_s.try_into().unwrap_or([0; 32]);
    let mut v = sig_v;
    
    let result = unsafe { ecdsa__recover_public_key_from_signature_(message, &r_array, &s_array, &mut v) };
    result.to_vec()
}

pub fn ecdsa_verify_signature_swift(message: &[u8], public_key: &[u8], sig_r: &[u8], sig_s: &[u8], sig_v: u8) -> bool {
    if public_key.len() != 64 || sig_r.len() != 32 || sig_s.len() != 32 {
        return false;
    }
    let pub_key_array: [u8; 64] = public_key.try_into().unwrap_or([0; 64]);
    let r_array: [u8; 32] = sig_r.try_into().unwrap_or([0; 32]);
    let s_array: [u8; 32] = sig_s.try_into().unwrap_or([0; 32]);
    
    unsafe { ecdsa__verify_signature_(message, &pub_key_array, &r_array, &s_array, &sig_v) }
}

// ECDSA secp256r1
pub fn ecdsa_r_compute_public_key_swift(private_key: &[u8]) -> Vec<u8> {
    if private_key.len() != 32 {
        return vec![];
    }
    let key_array: [u8; 32] = private_key.try_into().unwrap_or([0; 32]);
    let result = unsafe { ecdsa_r_compute_public_key(&key_array) };
    result.to_vec()
}

pub fn ecdsa_r_construct_signature_swift(message: &[u8], private_key: &[u8]) -> Vec<u8> {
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

pub fn ecdsa_r_recover_public_key_from_signature_swift(message: &[u8], sig_r: &[u8], sig_s: &[u8], sig_v: u8) -> Vec<u8> {
    if sig_r.len() != 32 || sig_s.len() != 32 {
        return vec![];
    }
    let r_array: [u8; 32] = sig_r.try_into().unwrap_or([0; 32]);
    let s_array: [u8; 32] = sig_s.try_into().unwrap_or([0; 32]);
    let mut v = sig_v;
    
    let result = unsafe { ecdsa_r_recover_public_key_from_signature_(message, &r_array, &s_array, &mut v) };
    result.to_vec()
}

pub fn ecdsa_r_verify_signature_swift(message: &[u8], public_key: &[u8], sig_r: &[u8], sig_s: &[u8], sig_v: u8) -> bool {
    if public_key.len() != 64 || sig_r.len() != 32 || sig_s.len() != 32 {
        return false;
    }
    let pub_key_array: [u8; 64] = public_key.try_into().unwrap_or([0; 64]);
    let r_array: [u8; 32] = sig_r.try_into().unwrap_or([0; 32]);
    let s_array: [u8; 32] = sig_s.try_into().unwrap_or([0; 32]);
    
    unsafe { ecdsa_r_verify_signature_(message, &pub_key_array, &r_array, &s_array, &sig_v) }
}

// Grumpkin
pub fn ecc_grumpkin_mul_swift(point_buf: &[u8], scalar_buf: &[u8]) -> Vec<u8> {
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

pub fn ecc_grumpkin_add_swift(point_a_buf: &[u8], point_b_buf: &[u8]) -> Vec<u8> {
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

pub fn ecc_grumpkin_batch_mul_swift(points_buf: &[u8], scalar_buf: &[u8], num_points: u32) -> Vec<u8> {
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

pub fn ecc_grumpkin_get_random_scalar_mod_circuit_modulus_swift() -> Vec<u8> {
    let result = unsafe { ecc_grumpkin__get_random_scalar_mod_circuit_modulus() };
    result.to_buffer()
}

pub fn ecc_grumpkin_reduce512_buffer_mod_circuit_modulus_swift(input: &[u8]) -> Vec<u8> {
    if input.len() != 64 {
        return vec![];
    }
    let mut input_data = [0u8; 64];
    input_data.copy_from_slice(input);
    
    let result = unsafe { ecc_grumpkin__reduce512_buffer_mod_circuit_modulus(&input_data) };
    result.to_buffer()
}

// Pedersen
pub fn pedersen_commit_swift(inputs: &[u8], hash_index: u32) -> Vec<u8> {
    let fr_inputs = bytes_to_fr_array(inputs);
    let result = unsafe { pedersen_commit(&fr_inputs, hash_index) };
    result.to_buffer()
}

pub fn pedersen_hash_swift(inputs: &[u8], hash_index: u32) -> Vec<u8> {
    let fr_inputs = bytes_to_fr_array(inputs);
    let result = unsafe { pedersen_hash(&fr_inputs, hash_index) };
    result.to_buffer()
}

pub fn pedersen_hashes_swift(inputs: &[u8], hash_index: u32) -> Vec<u8> {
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

pub fn pedersen_hash_buffer_swift(inputs: &[u8], hash_index: u32) -> Vec<u8> {
    let result = unsafe { pedersen_hash_buffer(inputs, hash_index) };
    result.to_buffer()
}

// Poseidon2
pub fn poseidon2_hash_swift(inputs: &[u8]) -> Vec<u8> {
    let fr_inputs = bytes_to_fr_array(inputs);
    let result = unsafe { poseidon2_hash(&fr_inputs) };
    result.to_buffer()
}

pub fn poseidon2_hashes_swift(inputs: &[u8]) -> Vec<u8> {
    let fr_inputs = bytes_to_fr_array(inputs);
    let results = unsafe { poseidon2_hashes(&fr_inputs) };
    
    let mut output = Vec::with_capacity(results.len() * 32);
    for fr in results {
        output.extend_from_slice(&fr.to_buffer());
    }
    output
}

pub fn poseidon2_permutation_swift(inputs: &[u8]) -> Vec<u8> {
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

pub fn schnorr_multisig_create_multisig_public_key_swift(public_key: &[u8]) -> Vec<u8> {
    if public_key.len() != 32 {
        return vec![];
    }
    let mut key_data = [0u8; 32];
    key_data.copy_from_slice(public_key);
    let fq_key = bb_rs::barretenberg_api::models::Fq::from_buffer(key_data);
    
    let result = unsafe { schnorr_multisig_create_multisig_public_key(&fq_key) };
    result.to_vec()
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

// ===== SRS =====
pub fn srs_init_srs_swift(points_buf: &[u8], num_points: u32, g2_point_buf: &[u8]) {
    unsafe {
        init_srs(points_buf, num_points, g2_point_buf);
    }
}

pub fn srs_init_grumpkin_srs_swift(points_buf: &[u8], num_points: u32) {
    unsafe {
        init_grumpkin_srs(points_buf, num_points);
    }
}
