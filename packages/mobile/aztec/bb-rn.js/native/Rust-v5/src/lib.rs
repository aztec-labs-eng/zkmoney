//! BBRN (Barretenberg React Native)
//!
//! Rust bindings for Barretenberg v4 via barretenberg-rs bbapi,
//! exposed via C ABI for JSI/Nitro.
//!
//! Architecture:
//! ```text
//! JavaScript (React Native)
//!     -> JSI (zero-copy ArrayBuffers)
//! Objective-C++ (BBRN.mm)
//!     -> C ABI (bbrn.h)
//! Rust (libbbrn.a - this crate)
//!     -> barretenberg_rs::BarretenbergApi<FfiBackend> (bbapi msgpack RPC)
//! C++ Barretenberg v4
//! ```

use std::os::raw::{c_char, c_uchar};
use std::slice;
use std::sync::{Mutex, OnceLock};

use barretenberg_rs::api::BarretenbergApi;
use barretenberg_rs::backends::ffi::FfiBackend;
use barretenberg_rs::generated_types::*;

mod local_srs;
mod witness_processing;

// ============================================================================
// Global API Instance (thread-safe, single bbapi backend)
// ============================================================================

static BBAPI: OnceLock<Mutex<BarretenbergApi<FfiBackend>>> = OnceLock::new();

pub fn get_api() -> &'static Mutex<BarretenbergApi<FfiBackend>> {
    BBAPI.get_or_init(|| Mutex::new(BarretenbergApi::new(FfiBackend::default())))
}

// ============================================================================
// Last Error (thread-safe error propagation to C/ObjC++ callers)
// ============================================================================

static LAST_ERROR: OnceLock<Mutex<String>> = OnceLock::new();

fn set_last_error(msg: &str) {
    let lock = LAST_ERROR.get_or_init(|| Mutex::new(String::new()));
    if let Ok(mut s) = lock.lock() {
        s.clear();
        s.push_str(msg);
    }
}

#[no_mangle]
pub extern "C" fn bb_get_last_error(out: *mut *mut c_char, len_out: *mut usize) -> bool {
    if out.is_null() || len_out.is_null() {
        return false;
    }
    let lock = LAST_ERROR.get_or_init(|| Mutex::new(String::new()));
    let Ok(s) = lock.lock() else {
        return false;
    };
    if s.is_empty() {
        return false;
    }
    let bytes = s.as_bytes();
    let boxed = bytes.to_vec().into_boxed_slice();
    unsafe {
        *len_out = boxed.len();
        *out = Box::into_raw(boxed) as *mut c_char;
    }
    true
}

// ============================================================================
// Helpers
// ============================================================================

#[inline]
fn slice_from_ptr<'a>(ptr: *const c_uchar, len: usize) -> Option<&'a [u8]> {
    if len == 0 {
        return Some(&[]);
    }
    if ptr.is_null() {
        None
    } else {
        Some(unsafe { slice::from_raw_parts(ptr, len) })
    }
}

#[inline]
fn write_fixed(result: &[u8], out: *mut c_uchar, size: usize) -> bool {
    if out.is_null() || result.len() != size {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(result.as_ptr(), out, size);
    }
    true
}

#[inline]
fn write_dynamic(result: Vec<u8>, out_ptr: *mut *mut c_uchar, out_len: *mut usize) -> bool {
    if out_ptr.is_null() || out_len.is_null() || result.is_empty() {
        return false;
    }
    let boxed = result.into_boxed_slice();
    unsafe {
        *out_len = boxed.len();
        *out_ptr = Box::into_raw(boxed) as *mut c_uchar;
    }
    true
}

#[inline]
fn to_array<const N: usize>(slice: &[u8]) -> Option<[u8; N]> {
    slice.try_into().ok()
}

fn make_grumpkin_point(buf: &[u8; 64]) -> GrumpkinPoint {
    GrumpkinPoint {
        x: buf[..32].to_vec(),
        y: buf[32..].to_vec(),
    }
}

fn grumpkin_point_to_bytes(p: &GrumpkinPoint) -> Vec<u8> {
    [p.x.as_slice(), p.y.as_slice()].concat()
}

fn make_bn254_g1(buf: &[u8; 64]) -> Bn254G1Point {
    Bn254G1Point {
        x: buf[..32].to_vec(),
        y: buf[32..].to_vec(),
    }
}

fn bn254_g1_to_bytes(p: &Bn254G1Point) -> Vec<u8> {
    [p.x.as_slice(), p.y.as_slice()].concat()
}

fn make_bn254_g2(buf: &[u8; 128]) -> Bn254G2Point {
    Bn254G2Point {
        x: [buf[0..32].to_vec(), buf[32..64].to_vec()],
        y: [buf[64..96].to_vec(), buf[96..128].to_vec()],
    }
}

fn bn254_g2_to_bytes(p: &Bn254G2Point) -> Vec<u8> {
    [
        p.x[0].as_slice(),
        p.x[1].as_slice(),
        p.y[0].as_slice(),
        p.y[1].as_slice(),
    ]
    .concat()
}

fn make_secp256k1_point(buf: &[u8; 64]) -> Secp256k1Point {
    Secp256k1Point {
        x: buf[..32].to_vec(),
        y: buf[32..].to_vec(),
    }
}

fn secp256k1_point_to_bytes(p: &Secp256k1Point) -> Vec<u8> {
    [p.x.as_slice(), p.y.as_slice()].concat()
}

fn make_secp256r1_point(buf: &[u8; 64]) -> Secp256r1Point {
    Secp256r1Point {
        x: buf[..32].to_vec(),
        y: buf[32..].to_vec(),
    }
}

fn secp256r1_point_to_bytes(p: &Secp256r1Point) -> Vec<u8> {
    [p.x.as_slice(), p.y.as_slice()].concat()
}

/// Flatten ChonkProof fields into a single buffer of 32-byte chunks.
/// v5 (bb 5.0.0-nightly.20260701): the goblin nesting is gone — ChonkProof is
/// five flat Vec<Vec<u8>> components, flattened in declared (msgpack) order.
fn flatten_chonk_proof(proof: &ChonkProof) -> Vec<u8> {
    let mut out = Vec::new();
    for f in &proof.hiding_oink_proof {
        out.extend_from_slice(f);
    }
    for f in &proof.merge_proof {
        out.extend_from_slice(f);
    }
    for f in &proof.eccvm_proof {
        out.extend_from_slice(f);
    }
    for f in &proof.ipa_proof {
        out.extend_from_slice(f);
    }
    for f in &proof.joint_proof {
        out.extend_from_slice(f);
    }
    out
}

/// Split 32-byte-chunked input into Vec<Vec<u8>> for bbapi calls expecting field arrays.
fn bytes_to_field_vecs(data: &[u8]) -> Vec<Vec<u8>> {
    data.chunks(32).map(|c| c.to_vec()).collect()
}

/// Gate-count input step from JS (different field names than the proving path).
/// JS sends: { functionName, bytecode (already decompressed), witness (empty), vk }
#[derive(serde::Deserialize)]
struct GateCountStep {
    #[serde(rename = "functionName")]
    function_name: String,
    #[serde(with = "serde_bytes")]
    bytecode: Vec<u8>,
}

// ============================================================================
// C ABI Exports
// ============================================================================

#[no_mangle]
pub extern "C" fn bb_free_buffer(ptr: *mut c_uchar, len: usize) {
    if !ptr.is_null() && len > 0 {
        unsafe {
            let _ = Box::from_raw(slice::from_raw_parts_mut(ptr, len));
        }
    }
}

// ========== ACIR Proving (Chonk loop) ==========

#[no_mangle]
pub extern "C" fn bb_acir_prove_aztec_client(
    raw_steps_ptr: *const c_uchar,
    raw_steps_len: usize,
    proof_out: *mut *mut c_uchar,
    proof_len_out: *mut usize,
    vk_out: *mut *mut c_uchar,
    vk_len_out: *mut usize,
) -> bool {
    let Some(raw_steps) = slice_from_ptr(raw_steps_ptr, raw_steps_len) else {
        return false;
    };
    if proof_out.is_null() || vk_out.is_null() || proof_len_out.is_null() || vk_len_out.is_null() {
        return false;
    }

    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        use std::time::Instant;
        let t_total = Instant::now();

        // Phase 1: Deserialize raw steps from msgpack (fast — just unpacking, no heavy processing)
        let t0 = Instant::now();
        let raw_steps: Vec<witness_processing::RawExecutionStep> = rmp_serde::from_slice(raw_steps)
            .map_err(|e| format!("Failed to deserialize MessagePack: {}", e))?;
        let num_circuits = raw_steps.len();
        if num_circuits == 0 {
            return Err("No execution steps provided".to_string());
        }

        println!(
            "[Perf][Rust] msgpack deserialize: {}ms ({} circuits)",
            t0.elapsed().as_millis(),
            num_circuits
        );

        // Phase 2: Pipeline — process steps in background thread, accumulate in foreground.
        // Hides ~130ms of parse/decompress time behind the first accumulation (~400ms).
        let (tx, rx) = std::sync::mpsc::sync_channel::<
            Result<witness_processing::ProcessedExecutionStep, String>,
        >(2);
        let parser = std::thread::spawn(move || {
            for raw in raw_steps {
                if tx.send(witness_processing::process_raw_step(raw)).is_err() {
                    break;
                }
            }
        });

        let api_lock = get_api();
        let mut api = api_lock.lock().map_err(|e| format!("Lock: {}", e))?;

        api.chonk_start(num_circuits as u32)
            .map_err(|e| format!("chonk_start: {:?}", e))?;

        let t_accum = Instant::now();
        for step_result in rx {
            let step = step_result?;
            let t_step = Instant::now();
            // Move fields out of step — avoids cloning large bytecode/vk buffers.
            // Partial move: witness remains accessible after moving the other fields.
            let name = step.function_name;
            let circuit = CircuitInput {
                name: name.clone(),
                bytecode: step.bytecode,
                verification_key: step.vk,
            };
            api.chonk_load(circuit)
                .map_err(|e| format!("chonk_load({}): {:?}", name, e))?;
            api.chonk_accumulate(&step.witness)
                .map_err(|e| format!("chonk_accumulate({}): {:?}", name, e))?;
            println!(
                "[Perf][Rust] load+accumulate '{}': {}ms",
                name,
                t_step.elapsed().as_millis()
            );
        }
        println!(
            "[Perf][Rust] total accumulate: {}ms",
            t_accum.elapsed().as_millis()
        );

        parser
            .join()
            .map_err(|_| "Parser thread panicked".to_string())?;

        // Phase 3: Generate proof (chonk_prove already verifies internally as sanity check)
        let t_prove = Instant::now();
        let prove_resp = api
            .chonk_prove()
            .map_err(|e| format!("chonk_prove: {:?}", e))?;
        println!(
            "[Perf][Rust] chonk_prove: {}ms",
            t_prove.elapsed().as_millis()
        );

        // chonk_compute_vk skipped — JS caller discards the VK (only uses the proof).
        // Saves ~148ms. If VK is ever needed, re-enable this call.

        println!(
            "[Perf][Rust] TOTAL native prove: {}ms",
            t_total.elapsed().as_millis()
        );

        let proof_buf = flatten_chonk_proof(&prove_resp.proof);
        Ok::<_, String>((proof_buf, Vec::<u8>::new()))
    })) {
        Ok(Ok((proof, vk))) => {
            let proof_box = proof.into_boxed_slice();
            unsafe {
                *proof_len_out = proof_box.len();
                *proof_out = Box::into_raw(proof_box) as *mut c_uchar;
                *vk_len_out = vk.len();
                if vk.is_empty() {
                    *vk_out = std::ptr::null_mut();
                } else {
                    let vk_box = vk.into_boxed_slice();
                    *vk_out = Box::into_raw(vk_box) as *mut c_uchar;
                }
            }
            true
        }
        Ok(Err(e)) => {
            eprintln!("[bb_acir_prove_aztec_client] ERROR: {}", e);
            set_last_error(&e);
            false
        }
        Err(e) => {
            let msg = format!("Internal panic: {:?}", e);
            eprintln!("[bb_acir_prove_aztec_client] PANIC: {:?}", e);
            set_last_error(&msg);
            false
        }
    }
}

// ========== Gate Count (ChonkStats) ==========

#[no_mangle]
pub extern "C" fn bb_acir_gates_aztec_client(
    ivc_inputs_ptr: *const c_uchar,
    ivc_inputs_len: usize,
    gates_out: *mut *mut c_uchar,
    gates_len_out: *mut usize,
) -> bool {
    let Some(ivc_inputs) = slice_from_ptr(ivc_inputs_ptr, ivc_inputs_len) else {
        return false;
    };

    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(
        || -> Result<Vec<u8>, String> {
            let steps: Vec<GateCountStep> = rmp_serde::from_slice(ivc_inputs)
                .map_err(|e| format!("Failed to deserialize gate-count input: {}", e))?;
            let step = steps.into_iter().next().ok_or("No steps in input")?;

            let circuit = CircuitInputNoVK {
                name: step.function_name,
                bytecode: step.bytecode,
            };

            let api_lock = get_api();
            let mut api = api_lock.lock().map_err(|e| format!("Lock: {}", e))?;
            let resp = api
                .chonk_stats(circuit, false)
                .map_err(|e| format!("chonk_stats: {:?}", e))?;

            let mut buf = Vec::with_capacity(8);
            buf.extend_from_slice(&0u32.to_be_bytes());
            buf.extend_from_slice(&resp.circuit_size.to_be_bytes());
            Ok(buf)
        },
    )) {
        Ok(Ok(gates)) => write_dynamic(gates, gates_out, gates_len_out),
        Ok(Err(e)) => {
            eprintln!("[bb_acir_gates_aztec_client] ERROR: {}", e);
            set_last_error(&e);
            false
        }
        Err(e) => {
            let msg = format!("Internal panic: {:?}", e);
            eprintln!("[bb_acir_gates_aztec_client] PANIC: {}", msg);
            set_last_error(&msg);
            false
        }
    }
}

// ========== VK as Fields ==========

#[no_mangle]
pub extern "C" fn bb_acir_vk_as_fields_mega_honk(
    vk_ptr: *const c_uchar,
    vk_len: usize,
    out_ptr: *mut *mut c_uchar,
    out_len: *mut usize,
) -> bool {
    let Some(vk_buf) = slice_from_ptr(vk_ptr, vk_len) else {
        return false;
    };
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(
        || -> Result<Vec<u8>, String> {
            let api_lock = get_api();
            let mut api = api_lock.lock().map_err(|e| format!("Lock: {}", e))?;
            let resp = api
                .mega_vk_as_fields(vk_buf)
                .map_err(|e| format!("mega_vk_as_fields: {:?}", e))?;
            let num_fields = resp.fields.len() as u32;
            let mut output = Vec::with_capacity(4 + num_fields as usize * 32);
            output.extend_from_slice(&num_fields.to_be_bytes());
            for f in &resp.fields {
                output.extend_from_slice(f);
            }
            Ok(output)
        },
    )) {
        Ok(Ok(fields)) => write_dynamic(fields, out_ptr, out_len),
        Ok(Err(e)) => {
            eprintln!("[bb_acir_vk_as_fields_mega_honk] ERROR: {}", e);
            set_last_error(&e);
            false
        }
        Err(e) => {
            let msg = format!("Internal panic: {:?}", e);
            eprintln!("[bb_acir_vk_as_fields_mega_honk] PANIC: {}", msg);
            set_last_error(&msg);
            false
        }
    }
}

// ========== SRS Initialization ==========

#[no_mangle]
pub extern "C" fn bb_srs_init_srs(path_ptr: *const std::os::raw::c_char, num_points: u32) -> bool {
    if path_ptr.is_null() {
        return false;
    }
    match std::panic::catch_unwind(|| {
        let path = unsafe { std::ffi::CStr::from_ptr(path_ptr) }
            .to_str()
            .ok()?;
        local_srs::init_srs(path, num_points).ok()
    }) {
        Ok(Some(())) => true,
        Ok(None) => {
            eprintln!("[bb_srs_init_srs] ERROR: Failed");
            false
        }
        Err(e) => {
            eprintln!("[bb_srs_init_srs] PANIC: {:?}", e);
            false
        }
    }
}

#[no_mangle]
pub extern "C" fn bb_srs_init_grumpkin_srs(
    path_ptr: *const std::os::raw::c_char,
    num_points: u32,
) -> bool {
    if path_ptr.is_null() {
        return false;
    }
    match std::panic::catch_unwind(|| {
        let path = unsafe { std::ffi::CStr::from_ptr(path_ptr) }
            .to_str()
            .ok()?;
        local_srs::init_grumpkin_srs(path, num_points).ok()
    }) {
        Ok(Some(())) => true,
        Ok(None) => {
            eprintln!("[bb_srs_init_grumpkin_srs] ERROR: Failed");
            false
        }
        Err(e) => {
            eprintln!("[bb_srs_init_grumpkin_srs] PANIC: {:?}", e);
            false
        }
    }
}

// ========== Pedersen ==========

#[no_mangle]
pub extern "C" fn bb_pedersen_commit(
    inputs_ptr: *const c_uchar,
    inputs_len: usize,
    hash_index: u32,
    out: *mut c_uchar,
) -> bool {
    let Some(inputs) = slice_from_ptr(inputs_ptr, inputs_len) else {
        return false;
    };
    let field_vecs = bytes_to_field_vecs(inputs);
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.pedersen_commit(field_vecs, hash_index) {
        Ok(resp) => write_fixed(&grumpkin_point_to_bytes(&resp.point), out, 64),
        Err(e) => {
            eprintln!("[bb_pedersen_commit] {:?}", e);
            false
        }
    }
}

#[no_mangle]
pub extern "C" fn bb_pedersen_hash(
    inputs_ptr: *const c_uchar,
    inputs_len: usize,
    hash_index: u32,
    out: *mut c_uchar,
) -> bool {
    let Some(inputs) = slice_from_ptr(inputs_ptr, inputs_len) else {
        return false;
    };
    let field_vecs = bytes_to_field_vecs(inputs);
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.pedersen_hash(field_vecs, hash_index) {
        Ok(resp) => write_fixed(&resp.hash, out, 32),
        Err(e) => {
            eprintln!("[bb_pedersen_hash] {:?}", e);
            false
        }
    }
}

#[no_mangle]
pub extern "C" fn bb_pedersen_hashes(
    inputs_ptr: *const c_uchar,
    inputs_len: usize,
    hash_index: u32,
    out_ptr: *mut *mut c_uchar,
    out_len: *mut usize,
) -> bool {
    let Some(inputs) = slice_from_ptr(inputs_ptr, inputs_len) else {
        return false;
    };
    let fields = bytes_to_field_vecs(inputs);
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    let mut output = Vec::new();
    for pair in fields.chunks(2) {
        match api.pedersen_hash(pair.to_vec(), hash_index) {
            Ok(resp) => output.extend_from_slice(&resp.hash),
            Err(e) => {
                eprintln!("[bb_pedersen_hashes] {:?}", e);
                return false;
            }
        }
    }
    write_dynamic(output, out_ptr, out_len)
}

#[no_mangle]
pub extern "C" fn bb_pedersen_hash_buffer(
    inputs_ptr: *const c_uchar,
    inputs_len: usize,
    hash_index: u32,
    out: *mut c_uchar,
) -> bool {
    let Some(inputs) = slice_from_ptr(inputs_ptr, inputs_len) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.pedersen_hash_buffer(inputs, hash_index) {
        Ok(resp) => write_fixed(&resp.hash, out, 32),
        Err(e) => {
            eprintln!("[bb_pedersen_hash_buffer] {:?}", e);
            false
        }
    }
}

// ========== Poseidon2 ==========

#[no_mangle]
pub extern "C" fn bb_poseidon2_hash(
    inputs_ptr: *const c_uchar,
    inputs_len: usize,
    out: *mut c_uchar,
) -> bool {
    // eprintln!("[bb_poseidon2_hash] ENTER ptr={:?} len={} out={:?}", inputs_ptr, inputs_len, out);

    let Some(inputs) = slice_from_ptr(inputs_ptr, inputs_len) else {
        let msg = format!(
            "slice_from_ptr failed: ptr={:?} len={}",
            inputs_ptr, inputs_len
        );
        // eprintln!("[bb_poseidon2_hash] {}", msg);
        set_last_error(&msg);
        return false;
    };
    let field_vecs = bytes_to_field_vecs(inputs);
    // eprintln!("[bb_poseidon2_hash] field_vecs.len()={}, each 32 bytes", field_vecs.len());

    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(e) => {
            let msg = format!("mutex lock failed: {}", e);
            // eprintln!("[bb_poseidon2_hash] {}", msg);
            set_last_error(&msg);
            return false;
        }
    };
    // eprintln!("[bb_poseidon2_hash] api locked, calling poseidon2_hash...");

    match api.poseidon2_hash(field_vecs) {
        Ok(resp) => {
            // eprintln!("[bb_poseidon2_hash] OK hash.len()={}", resp.hash.len());
            write_fixed(&resp.hash, out, 32)
        }
        Err(e) => {
            let msg = format!("poseidon2_hash error: {:?}", e);
            // eprintln!("[bb_poseidon2_hash] {}", msg);
            set_last_error(&msg);
            false
        }
    }
}

#[no_mangle]
pub extern "C" fn bb_poseidon2_hashes(
    inputs_ptr: *const c_uchar,
    inputs_len: usize,
    out_ptr: *mut *mut c_uchar,
    out_len: *mut usize,
) -> bool {
    let Some(inputs) = slice_from_ptr(inputs_ptr, inputs_len) else {
        return false;
    };
    let fields = bytes_to_field_vecs(inputs);
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    let mut output = Vec::new();
    for field in &fields {
        match api.poseidon2_hash(vec![field.clone()]) {
            Ok(resp) => output.extend_from_slice(&resp.hash),
            Err(e) => {
                eprintln!("[bb_poseidon2_hashes] {:?}", e);
                return false;
            }
        }
    }
    write_dynamic(output, out_ptr, out_len)
}

#[no_mangle]
pub extern "C" fn bb_poseidon2_permutation(
    inputs_ptr: *const c_uchar,
    inputs_len: usize,
    out_ptr: *mut *mut c_uchar,
    out_len: *mut usize,
) -> bool {
    let Some(inputs) = slice_from_ptr(inputs_ptr, inputs_len) else {
        return false;
    };
    let fields = bytes_to_field_vecs(inputs);
    if fields.len() != 4 {
        return false;
    }
    let arr: [Vec<u8>; 4] = [
        fields[0].clone(),
        fields[1].clone(),
        fields[2].clone(),
        fields[3].clone(),
    ];
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.poseidon2_permutation(arr) {
        Ok(resp) => {
            let mut output = Vec::with_capacity(4 + 4 * 32);
            output.extend_from_slice(&4u32.to_be_bytes());
            for f in &resp.outputs {
                output.extend_from_slice(f);
            }
            write_dynamic(output, out_ptr, out_len)
        }
        Err(e) => {
            eprintln!("[bb_poseidon2_permutation] {:?}", e);
            false
        }
    }
}

// ========== Blake2s ==========

#[no_mangle]
pub extern "C" fn bb_blake2s(
    inputs_ptr: *const c_uchar,
    inputs_len: usize,
    out: *mut c_uchar,
) -> bool {
    let Some(inputs) = slice_from_ptr(inputs_ptr, inputs_len) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.blake2s(inputs) {
        Ok(resp) => write_fixed(&resp.hash, out, 32),
        Err(e) => {
            eprintln!("[bb_blake2s] {:?}", e);
            false
        }
    }
}

#[no_mangle]
pub extern "C" fn bb_blake2s_to_field(
    inputs_ptr: *const c_uchar,
    inputs_len: usize,
    out: *mut c_uchar,
) -> bool {
    let Some(inputs) = slice_from_ptr(inputs_ptr, inputs_len) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.blake2s_to_field(inputs) {
        Ok(resp) => write_fixed(&resp.field, out, 32),
        Err(e) => {
            eprintln!("[bb_blake2s_to_field] {:?}", e);
            false
        }
    }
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
    if iv_len != 16 || key_len != 16 {
        return false;
    }
    let Some(input) = slice_from_ptr(input_ptr, input_len) else {
        return false;
    };
    let Some(iv) = slice_from_ptr(iv_ptr, 16) else {
        return false;
    };
    let Some(key) = slice_from_ptr(key_ptr, 16) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.aes_encrypt(input, iv, key, input_len as u32) {
        Ok(resp) => write_dynamic(resp.ciphertext, out_ptr, out_len),
        Err(e) => {
            eprintln!("[bb_aes_encrypt_buffer_cbc] {:?}", e);
            false
        }
    }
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
    if iv_len != 16 || key_len != 16 {
        return false;
    }
    let Some(input) = slice_from_ptr(input_ptr, input_len) else {
        return false;
    };
    let Some(iv) = slice_from_ptr(iv_ptr, 16) else {
        return false;
    };
    let Some(key) = slice_from_ptr(key_ptr, 16) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.aes_decrypt(input, iv, key, input_len as u32) {
        Ok(resp) => write_dynamic(resp.plaintext, out_ptr, out_len),
        Err(e) => {
            eprintln!("[bb_aes_decrypt_buffer_cbc] {:?}", e);
            false
        }
    }
}

// ========== BN254 Fr/Fq Sqrt ==========

#[no_mangle]
pub extern "C" fn bb_bn254_fr_sqrt(
    fr_ptr: *const c_uchar,
    fr_len: usize,
    out: *mut c_uchar,
) -> bool {
    if fr_len != 32 {
        return false;
    }
    let Some(fr_buf) = slice_from_ptr(fr_ptr, 32) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.bn254_fr_sqrt(fr_buf) {
        Ok(resp) => {
            if out.is_null() {
                return false;
            }
            if resp.is_square_root {
                let mut result = vec![1u8];
                result.extend_from_slice(&resp.value);
                unsafe {
                    std::ptr::copy_nonoverlapping(result.as_ptr(), out, result.len());
                }
            } else {
                unsafe {
                    *out = 0u8;
                }
            }
            true
        }
        Err(e) => {
            eprintln!("[bb_bn254_fr_sqrt] {:?}", e);
            false
        }
    }
}

#[no_mangle]
pub extern "C" fn bb_bn254_fq_sqrt(
    input_ptr: *const c_uchar,
    input_len: usize,
    out: *mut c_uchar,
) -> bool {
    if input_len != 32 {
        return false;
    }
    let Some(input_buf) = slice_from_ptr(input_ptr, 32) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.bn254_fq_sqrt(input_buf) {
        Ok(resp) => {
            if out.is_null() {
                return false;
            }
            if resp.is_square_root {
                let mut result = vec![1u8];
                result.extend_from_slice(&resp.value);
                unsafe {
                    std::ptr::copy_nonoverlapping(result.as_ptr(), out, result.len());
                }
            } else {
                unsafe {
                    *out = 0u8;
                }
            }
            true
        }
        Err(e) => {
            eprintln!("[bb_bn254_fq_sqrt] {:?}", e);
            false
        }
    }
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
    if point_len != 64 || scalar_len != 32 {
        return false;
    }
    let Some(point_buf) = slice_from_ptr(point_ptr, 64).and_then(|s| to_array::<64>(s)) else {
        return false;
    };
    let Some(scalar_buf) = slice_from_ptr(scalar_ptr, 32) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.grumpkin_mul(make_grumpkin_point(&point_buf), scalar_buf) {
        Ok(resp) => write_fixed(&grumpkin_point_to_bytes(&resp.point), out, 64),
        Err(e) => {
            eprintln!("[bb_ecc_grumpkin_mul] {:?}", e);
            false
        }
    }
}

#[no_mangle]
pub extern "C" fn bb_ecc_grumpkin_add(
    point_a_ptr: *const c_uchar,
    point_a_len: usize,
    point_b_ptr: *const c_uchar,
    point_b_len: usize,
    out: *mut c_uchar,
) -> bool {
    if point_a_len != 64 || point_b_len != 64 {
        return false;
    }
    let Some(a_arr) = slice_from_ptr(point_a_ptr, 64).and_then(|s| to_array::<64>(s)) else {
        return false;
    };
    let Some(b_arr) = slice_from_ptr(point_b_ptr, 64).and_then(|s| to_array::<64>(s)) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.grumpkin_add(make_grumpkin_point(&a_arr), make_grumpkin_point(&b_arr)) {
        Ok(resp) => write_fixed(&grumpkin_point_to_bytes(&resp.point), out, 64),
        Err(e) => {
            eprintln!("[bb_ecc_grumpkin_add] {:?}", e);
            false
        }
    }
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
    let Some(points_buf) = slice_from_ptr(points_ptr, points_len) else {
        return false;
    };
    let Some(scalar_buf) = slice_from_ptr(scalar_ptr, 32) else {
        return false;
    };
    if points_len != (num_points as usize * 64) {
        return false;
    }
    let points: Vec<GrumpkinPoint> = points_buf
        .chunks_exact(64)
        .filter_map(|c| to_array::<64>(c).map(|a| make_grumpkin_point(&a)))
        .collect();
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.grumpkin_batch_mul(points, scalar_buf) {
        Ok(resp) => {
            let output: Vec<u8> = resp
                .points
                .iter()
                .flat_map(|p| grumpkin_point_to_bytes(p))
                .collect();
            write_dynamic(output, out_ptr, out_len)
        }
        Err(e) => {
            eprintln!("[bb_ecc_grumpkin_batch_mul] {:?}", e);
            false
        }
    }
}

#[no_mangle]
pub extern "C" fn bb_ecc_grumpkin_get_random_scalar_mod_circuit_modulus(out: *mut c_uchar) -> bool {
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.grumpkin_get_random_fr(0) {
        Ok(resp) => write_fixed(&resp.value, out, 32),
        Err(e) => {
            eprintln!("[bb_ecc_grumpkin_get_random_scalar] {:?}", e);
            false
        }
    }
}

#[no_mangle]
pub extern "C" fn bb_ecc_grumpkin_reduce512_buffer_mod_circuit_modulus(
    input_ptr: *const c_uchar,
    input_len: usize,
    out: *mut c_uchar,
) -> bool {
    if input_len != 64 {
        return false;
    }
    let Some(input) = slice_from_ptr(input_ptr, 64) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.grumpkin_reduce512(input) {
        Ok(resp) => write_fixed(&resp.value, out, 32),
        Err(e) => {
            eprintln!("[bb_ecc_grumpkin_reduce512] {:?}", e);
            false
        }
    }
}

// ========== ECDSA secp256k1 ==========

#[no_mangle]
pub extern "C" fn bb_ecdsa_compute_public_key(
    private_key_ptr: *const c_uchar,
    private_key_len: usize,
    out: *mut c_uchar,
) -> bool {
    if private_key_len != 32 {
        return false;
    }
    let Some(pk) = slice_from_ptr(private_key_ptr, 32) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.ecdsa_secp256k1_compute_public_key(pk) {
        Ok(resp) => write_fixed(&secp256k1_point_to_bytes(&resp.public_key), out, 64),
        Err(e) => {
            eprintln!("[bb_ecdsa_compute_public_key] {:?}", e);
            false
        }
    }
}

#[no_mangle]
pub extern "C" fn bb_ecdsa_construct_signature(
    message_ptr: *const c_uchar,
    message_len: usize,
    private_key_ptr: *const c_uchar,
    private_key_len: usize,
    out: *mut c_uchar,
) -> bool {
    if private_key_len != 32 {
        return false;
    }
    let Some(msg) = slice_from_ptr(message_ptr, message_len) else {
        return false;
    };
    let Some(pk) = slice_from_ptr(private_key_ptr, 32) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.ecdsa_secp256k1_construct_signature(msg, pk) {
        Ok(resp) => {
            let mut result = Vec::with_capacity(65);
            result.extend_from_slice(&resp.r);
            result.extend_from_slice(&resp.s);
            result.push(resp.v);
            write_fixed(&result, out, 65)
        }
        Err(e) => {
            eprintln!("[bb_ecdsa_construct_signature] {:?}", e);
            false
        }
    }
}

#[no_mangle]
pub extern "C" fn bb_ecdsa_recover_public_key_from_signature(
    message_ptr: *const c_uchar,
    message_len: usize,
    signature_ptr: *const c_uchar,
    signature_len: usize,
    out: *mut c_uchar,
) -> bool {
    if signature_len != 65 {
        return false;
    }
    let Some(msg) = slice_from_ptr(message_ptr, message_len) else {
        return false;
    };
    let Some(sig) = slice_from_ptr(signature_ptr, 65) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.ecdsa_secp256k1_recover_public_key(msg, &sig[0..32], &sig[32..64], sig[64]) {
        Ok(resp) => write_fixed(&secp256k1_point_to_bytes(&resp.public_key), out, 64),
        Err(e) => {
            eprintln!("[bb_ecdsa_recover_public_key] {:?}", e);
            false
        }
    }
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
    if public_key_len != 64 || signature_len != 65 {
        return false;
    }
    let Some(msg) = slice_from_ptr(message_ptr, message_len) else {
        return false;
    };
    let Some(pubkey) = slice_from_ptr(public_key_ptr, 64).and_then(|s| to_array::<64>(s)) else {
        return false;
    };
    let Some(sig) = slice_from_ptr(signature_ptr, 65) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.ecdsa_secp256k1_verify_signature(
        msg,
        make_secp256k1_point(&pubkey),
        &sig[0..32],
        &sig[32..64],
        sig[64],
    ) {
        Ok(resp) => resp.verified,
        Err(e) => {
            eprintln!("[bb_ecdsa_verify_signature] {:?}", e);
            false
        }
    }
}

// ========== ECDSA secp256r1 ==========

#[no_mangle]
pub extern "C" fn bb_ecdsa_r_compute_public_key(
    private_key_ptr: *const c_uchar,
    private_key_len: usize,
    out: *mut c_uchar,
) -> bool {
    if private_key_len != 32 {
        return false;
    }
    let Some(pk) = slice_from_ptr(private_key_ptr, 32) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.ecdsa_secp256r1_compute_public_key(pk) {
        Ok(resp) => write_fixed(&secp256r1_point_to_bytes(&resp.public_key), out, 64),
        Err(e) => {
            eprintln!("[bb_ecdsa_r_compute_public_key] {:?}", e);
            false
        }
    }
}

#[no_mangle]
pub extern "C" fn bb_ecdsa_r_construct_signature(
    message_ptr: *const c_uchar,
    message_len: usize,
    private_key_ptr: *const c_uchar,
    private_key_len: usize,
    out: *mut c_uchar,
) -> bool {
    if private_key_len != 32 {
        return false;
    }
    let Some(msg) = slice_from_ptr(message_ptr, message_len) else {
        return false;
    };
    let Some(pk) = slice_from_ptr(private_key_ptr, 32) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.ecdsa_secp256r1_construct_signature(msg, pk) {
        Ok(resp) => {
            let mut result = Vec::with_capacity(65);
            result.extend_from_slice(&resp.r);
            result.extend_from_slice(&resp.s);
            result.push(resp.v);
            write_fixed(&result, out, 65)
        }
        Err(e) => {
            eprintln!("[bb_ecdsa_r_construct_signature] {:?}", e);
            false
        }
    }
}

#[no_mangle]
pub extern "C" fn bb_ecdsa_r_recover_public_key_from_signature(
    message_ptr: *const c_uchar,
    message_len: usize,
    signature_ptr: *const c_uchar,
    signature_len: usize,
    out: *mut c_uchar,
) -> bool {
    if signature_len != 65 {
        return false;
    }
    let Some(msg) = slice_from_ptr(message_ptr, message_len) else {
        return false;
    };
    let Some(sig) = slice_from_ptr(signature_ptr, 65) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.ecdsa_secp256r1_recover_public_key(msg, &sig[0..32], &sig[32..64], sig[64]) {
        Ok(resp) => write_fixed(&secp256r1_point_to_bytes(&resp.public_key), out, 64),
        Err(e) => {
            eprintln!("[bb_ecdsa_r_recover_public_key] {:?}", e);
            false
        }
    }
}

#[no_mangle]
pub extern "C" fn bb_ecdsa_r_verify_signature(
    message_ptr: *const c_uchar,
    message_len: usize,
    public_key_ptr: *const c_uchar,
    public_key_len: usize,
    signature_ptr: *const c_uchar,
    signature_len: usize,
) -> bool {
    if public_key_len != 64 || signature_len != 65 {
        return false;
    }
    let Some(msg) = slice_from_ptr(message_ptr, message_len) else {
        return false;
    };
    let Some(pubkey) = slice_from_ptr(public_key_ptr, 64).and_then(|s| to_array::<64>(s)) else {
        return false;
    };
    let Some(sig) = slice_from_ptr(signature_ptr, 65) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.ecdsa_secp256r1_verify_signature(
        msg,
        make_secp256r1_point(&pubkey),
        &sig[0..32],
        &sig[32..64],
        sig[64],
    ) {
        Ok(resp) => resp.verified,
        Err(e) => {
            eprintln!("[bb_ecdsa_r_verify_signature] {:?}", e);
            false
        }
    }
}

// ========== Schnorr ==========

#[no_mangle]
pub extern "C" fn bb_schnorr_compute_public_key(
    private_key_ptr: *const c_uchar,
    private_key_len: usize,
    out: *mut c_uchar,
) -> bool {
    if private_key_len != 32 {
        return false;
    }
    let Some(pk) = slice_from_ptr(private_key_ptr, 32) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.schnorr_compute_public_key(pk) {
        Ok(resp) => write_fixed(&grumpkin_point_to_bytes(&resp.public_key), out, 64),
        Err(e) => {
            eprintln!("[bb_schnorr_compute_public_key] {:?}", e);
            false
        }
    }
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
    if private_key_len != 32 {
        return false;
    }
    let Some(msg) = slice_from_ptr(message_ptr, message_len) else {
        return false;
    };
    let Some(pk) = slice_from_ptr(private_key_ptr, 32) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.schnorr_construct_signature(msg, pk) {
        Ok(resp) => {
            let mut result = Vec::with_capacity(64);
            result.extend_from_slice(&resp.s);
            result.extend_from_slice(&resp.e);
            write_dynamic(result, out_ptr, out_len)
        }
        Err(e) => {
            eprintln!("[bb_schnorr_construct_signature] {:?}", e);
            false
        }
    }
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
    if public_key_len != 64 || signature_len != 64 {
        return false;
    }
    let Some(msg) = slice_from_ptr(message_ptr, message_len) else {
        return false;
    };
    let Some(pubkey) = slice_from_ptr(public_key_ptr, 64).and_then(|s| to_array::<64>(s)) else {
        return false;
    };
    let Some(sig) = slice_from_ptr(signature_ptr, 64) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.schnorr_verify_signature(msg, make_grumpkin_point(&pubkey), &sig[0..32], &sig[32..64])
    {
        Ok(resp) => resp.verified,
        Err(e) => {
            eprintln!("[bb_schnorr_verify_signature] {:?}", e);
            false
        }
    }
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
    if point_len != 64 || scalar_len != 32 {
        return false;
    }
    let Some(point_arr) = slice_from_ptr(point_ptr, 64).and_then(|s| to_array::<64>(s)) else {
        return false;
    };
    let Some(scalar_buf) = slice_from_ptr(scalar_ptr, 32) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.secp256k1_mul(make_secp256k1_point(&point_arr), scalar_buf) {
        Ok(resp) => write_fixed(&secp256k1_point_to_bytes(&resp.point), out, 64),
        Err(e) => {
            eprintln!("[bb_ecc_secp256k1_mul] {:?}", e);
            false
        }
    }
}

#[no_mangle]
pub extern "C" fn bb_ecc_secp256k1_get_random_scalar_mod_circuit_modulus(
    out: *mut c_uchar,
) -> bool {
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.secp256k1_get_random_fr(0) {
        Ok(resp) => write_fixed(&resp.value, out, 32),
        Err(e) => {
            eprintln!("[bb_ecc_secp256k1_get_random_scalar] {:?}", e);
            false
        }
    }
}

#[no_mangle]
pub extern "C" fn bb_ecc_secp256k1_reduce512_buffer_mod_circuit_modulus(
    input_ptr: *const c_uchar,
    input_len: usize,
    out: *mut c_uchar,
) -> bool {
    if input_len != 64 {
        return false;
    }
    let Some(input) = slice_from_ptr(input_ptr, 64) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.secp256k1_reduce512(input) {
        Ok(resp) => write_fixed(&resp.value, out, 32),
        Err(e) => {
            eprintln!("[bb_ecc_secp256k1_reduce512] {:?}", e);
            false
        }
    }
}

// ========== BN254 G1 ECC ==========

#[no_mangle]
pub extern "C" fn bb_ecc_bn254_g1_mul(
    point_ptr: *const c_uchar,
    point_len: usize,
    scalar_ptr: *const c_uchar,
    scalar_len: usize,
    out: *mut c_uchar,
) -> bool {
    if point_len != 64 || scalar_len != 32 {
        return false;
    }
    let Some(point_arr) = slice_from_ptr(point_ptr, 64).and_then(|s| to_array::<64>(s)) else {
        return false;
    };
    let Some(scalar_buf) = slice_from_ptr(scalar_ptr, 32) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.bn254_g1_mul(make_bn254_g1(&point_arr), scalar_buf) {
        Ok(resp) => write_fixed(&bn254_g1_to_bytes(&resp.point), out, 64),
        Err(e) => {
            eprintln!("[bb_ecc_bn254_g1_mul] {:?}", e);
            false
        }
    }
}

// TODO: bbapi v4 does not expose G1 add/neg/eq. These use G1 mul with known scalars as workarounds.
// add(A,B) = implemented via double-scalar trick with mul - NOT POSSIBLE without add.
// For now these return errors. Add direct FFI or wait for bbapi to expose them.

#[no_mangle]
pub extern "C" fn bb_ecc_bn254_g1_add(
    _point_a_ptr: *const c_uchar,
    _point_a_len: usize,
    _point_b_ptr: *const c_uchar,
    _point_b_len: usize,
    _out: *mut c_uchar,
) -> bool {
    eprintln!("[bb_ecc_bn254_g1_add] Not available in bbapi v4; needs direct FFI or bbapi update");
    false
}

#[no_mangle]
pub extern "C" fn bb_ecc_bn254_g1_neg(
    _point_ptr: *const c_uchar,
    _point_len: usize,
    _out: *mut c_uchar,
) -> bool {
    eprintln!("[bb_ecc_bn254_g1_neg] Not available in bbapi v4; needs direct FFI or bbapi update");
    false
}

#[no_mangle]
pub extern "C" fn bb_ecc_bn254_g1_eq(
    _point_a_ptr: *const c_uchar,
    _point_a_len: usize,
    _point_b_ptr: *const c_uchar,
    _point_b_len: usize,
) -> bool {
    eprintln!("[bb_ecc_bn254_g1_eq] Not available in bbapi v4; needs direct FFI or bbapi update");
    false
}

#[no_mangle]
pub extern "C" fn bb_ecc_bn254_g1_is_on_curve(point_ptr: *const c_uchar, point_len: usize) -> bool {
    if point_len != 64 {
        return false;
    }
    let Some(point_arr) = slice_from_ptr(point_ptr, 64).and_then(|s| to_array::<64>(s)) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.bn254_g1_is_on_curve(make_bn254_g1(&point_arr)) {
        Ok(resp) => resp.is_on_curve,
        Err(e) => {
            eprintln!("[bb_ecc_bn254_g1_is_on_curve] {:?}", e);
            false
        }
    }
}

// ========== BN254 G2 ECC ==========
// NOTE: G2 mul requires a fix in barretenberg-rs generated_types.rs:
// Bn254G2Point.x/y ([Vec<u8>; 2]) must use serde_array2_bytes to serialize
// as msgpack bin32 blobs. Without this, bytes serialize as integer arrays
// and the C++ bbapi crashes on deserialization.

#[no_mangle]
pub extern "C" fn bb_ecc_bn254_g2_mul(
    point_ptr: *const c_uchar,
    point_len: usize,
    scalar_ptr: *const c_uchar,
    scalar_len: usize,
    out: *mut c_uchar,
) -> bool {
    if point_len != 128 || scalar_len != 32 {
        return false;
    }
    let Some(point_arr) = slice_from_ptr(point_ptr, 128).and_then(|s| to_array::<128>(s)) else {
        return false;
    };
    let Some(scalar_buf) = slice_from_ptr(scalar_ptr, 32) else {
        return false;
    };
    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.bn254_g2_mul(make_bn254_g2(&point_arr), scalar_buf) {
        Ok(resp) => write_fixed(&bn254_g2_to_bytes(&resp.point), out, 128),
        Err(e) => {
            eprintln!("[bb_ecc_bn254_g2_mul] {:?}", e);
            false
        }
    }
}

// TODO: bbapi v4 does not expose G2 add/neg/eq.

#[no_mangle]
pub extern "C" fn bb_ecc_bn254_g2_add(
    _point_a_ptr: *const c_uchar,
    _point_a_len: usize,
    _point_b_ptr: *const c_uchar,
    _point_b_len: usize,
    _out: *mut c_uchar,
) -> bool {
    eprintln!("[bb_ecc_bn254_g2_add] Not available in bbapi v4; needs direct FFI or bbapi update");
    false
}

#[no_mangle]
pub extern "C" fn bb_ecc_bn254_g2_neg(
    _point_ptr: *const c_uchar,
    _point_len: usize,
    _out: *mut c_uchar,
) -> bool {
    eprintln!("[bb_ecc_bn254_g2_neg] Not available in bbapi v4; needs direct FFI or bbapi update");
    false
}

#[no_mangle]
pub extern "C" fn bb_ecc_bn254_g2_eq(
    _point_a_ptr: *const c_uchar,
    _point_a_len: usize,
    _point_b_ptr: *const c_uchar,
    _point_b_len: usize,
) -> bool {
    eprintln!("[bb_ecc_bn254_g2_eq] Not available in bbapi v4; needs direct FFI or bbapi update");
    false
}

// ============================================================================
// UltraHonk Circuit Proving (for standalone Noir circuits like app_attest_chain)
// ============================================================================

// C++ globals from barretenberg/polynomials/backing_memory.hpp.
// Setting slow_low_memory = true makes polynomial storage use file-backed mmap
// instead of heap, trading ~2x proving speed for dramatically lower peak RAM.
extern "C" {
    static mut slow_low_memory: bool;
    static mut storage_budget: usize;
}

fn configure_low_memory(enabled: bool, budget_bytes: u64) {
    unsafe {
        slow_low_memory = enabled;
        if budget_bytes > 0 {
            storage_budget = budget_bytes as usize;
        }
    }
}

/// Default ProofSystemSettings for UltraHonk proving.
fn ultra_honk_settings() -> ProofSystemSettings {
    ProofSystemSettings {
        ipa_accumulation: false,
        oracle_hash_type: "poseidon2".to_string(),
        disable_zk: false,
        optimized_solidity_verifier: false,
    }
}

/// Prove a standalone ACIR circuit with UltraHonk.
///
/// Takes compressed bytecode + binary witness, returns msgpack-serialized
/// CircuitProveResponse containing proof fields, public inputs, and vk.
///
/// Output format: MessagePack-serialized { proof: Vec<Vec<u8>>, public_inputs: Vec<Vec<u8>>, vk: {...} }
#[no_mangle]
pub extern "C" fn bb_circuit_prove(
    bytecode_ptr: *const c_uchar,
    bytecode_len: usize,
    witness_ptr: *const c_uchar,
    witness_len: usize,
    result_out: *mut *mut c_uchar,
    result_len_out: *mut usize,
) -> bool {
    circuit_prove_with_settings(
        bytecode_ptr,
        bytecode_len,
        witness_ptr,
        witness_len,
        ultra_honk_settings(),
        result_out,
        result_len_out,
    )
}

/// circuit_prove with an explicit proof flavor: oracle_hash_type 0 = poseidon2,
/// 1 = keccak; disable_zk true = the no-zk flavor EVM HonkVerifiers expect.
#[no_mangle]
pub extern "C" fn bb_circuit_prove_flavored(
    bytecode_ptr: *const c_uchar,
    bytecode_len: usize,
    witness_ptr: *const c_uchar,
    witness_len: usize,
    oracle_hash_type: u32,
    disable_zk: bool,
    result_out: *mut *mut c_uchar,
    result_len_out: *mut usize,
) -> bool {
    let settings = ProofSystemSettings {
        ipa_accumulation: false,
        oracle_hash_type: if oracle_hash_type == 1 { "keccak" } else { "poseidon2" }.to_string(),
        disable_zk,
        optimized_solidity_verifier: false,
    };
    circuit_prove_with_settings(
        bytecode_ptr,
        bytecode_len,
        witness_ptr,
        witness_len,
        settings,
        result_out,
        result_len_out,
    )
}

fn circuit_prove_with_settings(
    bytecode_ptr: *const c_uchar,
    bytecode_len: usize,
    witness_ptr: *const c_uchar,
    witness_len: usize,
    settings: ProofSystemSettings,
    result_out: *mut *mut c_uchar,
    result_len_out: *mut usize,
) -> bool {
    let Some(bytecode) = slice_from_ptr(bytecode_ptr, bytecode_len) else {
        return false;
    };
    let Some(witness) = slice_from_ptr(witness_ptr, witness_len) else {
        return false;
    };
    if result_out.is_null() || result_len_out.is_null() {
        return false;
    }

    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let api_lock = get_api();
        let mut api = api_lock.lock().map_err(|e| format!("Lock: {}", e))?;

        // Decompress bytecode if gzipped (check for gzip magic bytes 0x1f 0x8b)
        let decompressed = if bytecode.len() >= 2 && bytecode[0] == 0x1f && bytecode[1] == 0x8b {
            use flate2::read::GzDecoder;
            use std::io::Read;
            let mut decoder = GzDecoder::new(bytecode);
            let mut buf = Vec::new();
            decoder
                .read_to_end(&mut buf)
                .map_err(|e| format!("Failed to decompress bytecode: {}", e))?;
            buf
        } else {
            bytecode.to_vec()
        };

        // Handle witness in multiple formats:
        // 1. Gzipped WitnessStack (0x1f 0x8b) → decompress
        // 2. Raw WitnessStack (0x02 or 0x03 format byte) → use as-is
        // 3. Binary witness from executeProtocolCircuit (4-byte index + 32-byte field pairs)
        //    → convert to WitnessStack format
        let witness_bytes = if witness.len() >= 2 && witness[0] == 0x1f && witness[1] == 0x8b {
            // Gzipped WitnessStack
            let mut decoder = flate2::read::GzDecoder::new(witness);
            let mut buf = Vec::new();
            std::io::Read::read_to_end(&mut decoder, &mut buf)
                .map_err(|e| format!("Failed to decompress witness: {}", e))?;
            buf
        } else if !witness.is_empty() && (witness[0] == 0x02 || witness[0] == 0x03) {
            // Already WitnessStack format (msgpack with format byte)
            witness.to_vec()
        } else if witness.len() % 36 == 0 && !witness.is_empty() {
            // Binary witness: 4-byte BE u32 index + 32-byte BE field per entry
            // Convert to WitnessStack format via witness_processing
            use acir::native_types::{Witness, WitnessMap, WitnessStack};
            use acir::AcirField;
            use acir::FieldElement;

            let mut map = WitnessMap::new();
            let mut offset = 0;
            while offset + 36 <= witness.len() {
                let index = u32::from_be_bytes([
                    witness[offset], witness[offset + 1],
                    witness[offset + 2], witness[offset + 3],
                ]);
                offset += 4;
                let mut field_bytes = [0u8; 32];
                field_bytes.copy_from_slice(&witness[offset..offset + 32]);
                offset += 32;
                map.insert(Witness(index), FieldElement::from_be_bytes_reduce(&field_bytes));
            }
            let witness_stack: WitnessStack<FieldElement> = map.into();
            witness_processing::serialize_witness_stack(&witness_stack)?
        } else {
            // Unknown format — pass through and let barretenberg decide
            witness.to_vec()
        };

        let circuit = CircuitInput {
            name: "app_attest_chain".to_string(),
            bytecode: decompressed,
            verification_key: vec![],
        };

        // Enable low-memory mode: file-backed mmap for polynomial storage.
        // Reduces peak RAM from ~2.5GB to <1GB at the cost of ~2x slower proving.
        // 2GB budget — polynomials beyond this fall back to heap.
        configure_low_memory(true, 2_147_483_648);

        eprintln!("[bb_circuit_prove] Starting UltraHonk prove (low_memory_mode, budget=2GB)...");
        let start = std::time::Instant::now();

        let resp = api
            .circuit_prove(circuit, &witness_bytes, settings)
            .map_err(|e| format!("circuit_prove: {:?}", e))?;

        eprintln!(
            "[bb_circuit_prove] Prove completed in {:.1}s",
            start.elapsed().as_secs_f64()
        );

        // Serialize response as msgpack for zero-copy transfer
        let serialized =
            rmp_serde::to_vec(&resp).map_err(|e| format!("Serialize response: {}", e))?;

        Ok::<_, String>(serialized)
    })) {
        Ok(Ok(result)) => write_dynamic(result, result_out, result_len_out),
        Ok(Err(e)) => {
            eprintln!("[bb_circuit_prove] ERROR: {}", e);
            set_last_error(&e);
            false
        }
        Err(e) => {
            eprintln!("[bb_circuit_prove] PANIC: {:?}", e);
            set_last_error("panic in bb_circuit_prove");
            false
        }
    }
}

/// Verify a standalone ACIR circuit proof with UltraHonk.
#[no_mangle]
pub extern "C" fn bb_circuit_verify(
    vk_ptr: *const c_uchar,
    vk_len: usize,
    public_inputs_ptr: *const c_uchar,
    public_inputs_len: usize,
    proof_ptr: *const c_uchar,
    proof_len: usize,
) -> bool {
    let Some(vk) = slice_from_ptr(vk_ptr, vk_len) else {
        return false;
    };
    let Some(pi_buf) = slice_from_ptr(public_inputs_ptr, public_inputs_len) else {
        return false;
    };
    let Some(proof_buf) = slice_from_ptr(proof_ptr, proof_len) else {
        return false;
    };

    // Parse public_inputs and proof from concatenated 32-byte fields
    let public_inputs: Vec<Vec<u8>> = pi_buf.chunks(32).map(|c| c.to_vec()).collect();
    let proof: Vec<Vec<u8>> = proof_buf.chunks(32).map(|c| c.to_vec()).collect();

    let settings = ultra_honk_settings();

    let api_lock = get_api();
    let mut api = match api_lock.lock() {
        Ok(a) => a,
        Err(_) => return false,
    };
    match api.circuit_verify(vk, public_inputs, proof, settings) {
        Ok(resp) => resp.verified,
        Err(e) => {
            eprintln!("[bb_circuit_verify] {:?}", e);
            set_last_error(&format!("{:?}", e));
            false
        }
    }
}
