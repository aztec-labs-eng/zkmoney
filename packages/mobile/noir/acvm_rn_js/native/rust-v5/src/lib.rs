#![allow(clippy::not_unsafe_ptr_arg_deref)]

use std::collections::HashMap;
use std::ffi::CStr;
use std::os::raw::{c_char, c_uchar};
use std::sync::Mutex;

use acvm::acir::circuit::Program;
use acvm::acir::native_types::{Witness, WitnessMap, WitnessStack};
use acvm::brillig_vm::brillig::{ForeignCallParam, ForeignCallResult};
use acvm::pwg::{ForeignCallWaitInfo, ACVMStatus, ACVM, OpcodeResolutionError, ResolvedAssertionPayload};
use acvm::{AcirField, FieldElement};
use bn254_blackbox_solver::Bn254BlackBoxSolver;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

// ============================================================================
// Types & Error Handling
// ============================================================================

#[derive(Serialize, Deserialize)]
struct OracleRequest {
    name: String,
    args: Vec<Vec<String>>,
}

// JSI result (binary witness for performance)
#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum BeginOrResumeResult {
    Pending {
        done: bool,
        token: String,
        requests: Vec<OracleRequest>,
    },
    Done {
        done: bool,
        #[serde(rename = "partialWitnessBinary", with = "serde_bytes")]
        partial_witness_binary: Vec<u8>,
        #[serde(rename = "returnWitness")]
        return_witness: Vec<u32>,
    },
}

// ============================================================================
// State Management
// ============================================================================

struct ExecutionState {
    program: Program<FieldElement>,
    _circuit_idx: usize,
    acvm: ACVM<'static, FieldElement, Bn254BlackBoxSolver>,
    _witness_stack: WitnessStack<FieldElement>,
}

lazy_static::lazy_static! {
    static ref EXECUTIONS: Mutex<HashMap<String, Box<ExecutionState>>> = Mutex::new(HashMap::new());
}

// ============================================================================
// Witness Conversion Helpers
// ============================================================================

/// Convert WitnessMap to binary format (FAST - 10-20x faster than hex strings!)
/// Format: 4 bytes (big-endian u32 index) + 32 bytes (field element)
fn witness_map_to_binary(witness_map: &WitnessMap<FieldElement>) -> Vec<u8> {
    let mut binary = Vec::with_capacity(witness_map.clone().into_iter().count() * 36);
    
    for (witness, value) in witness_map.clone().into_iter() {
        // Write index (4 bytes, big-endian)
        binary.extend_from_slice(&witness.witness_index().to_be_bytes());
        
        // Write field element (32 bytes, big-endian)
        binary.extend_from_slice(&value.to_be_bytes());
    }
    
    binary
}

// ============================================================================
// Foreign Call Conversion
// ============================================================================

fn foreign_call_to_json(foreign_call: &ForeignCallWaitInfo<FieldElement>) -> Vec<OracleRequest> {
    let args: Vec<Vec<String>> = foreign_call
        .inputs
        .iter()
        .map(|input| match input {
            ForeignCallParam::Single(value) => vec![format!("0x{}", value.to_hex())],
            ForeignCallParam::Array(values) => {
                values.iter().map(|v| format!("0x{}", v.to_hex())).collect()
            }
        })
        .collect();

    vec![OracleRequest {
        name: foreign_call.function.clone(),
        args,
    }]
}

// ============================================================================
// Assertion Error Extraction
// ============================================================================

#[derive(Serialize)]
struct SerializedAssertionPayload {
    selector: String,
    data: Vec<String>,
}

#[derive(Serialize)]
struct ExecutionErrorDetail {
    message: String,
    #[serde(rename = "rawAssertionPayload", skip_serializing_if = "Option::is_none")]
    raw_assertion_payload: Option<SerializedAssertionPayload>,
}

/// Custom error type that carries optional serialized error data for the JSI bridge
struct CircuitError {
    _message: String,
    /// JSON-encoded ExecutionErrorDetail, to be written to the output buffer
    error_json: Vec<u8>,
}

/// Extract assertion payload from OpcodeResolutionError and produce a CircuitError
/// with serialized error details (message + optional rawAssertionPayload).
fn extract_circuit_error(error: OpcodeResolutionError<FieldElement>) -> CircuitError {
    let (message, payload) = match &error {
        OpcodeResolutionError::UnsatisfiedConstrain { payload: Some(payload), .. }
        | OpcodeResolutionError::BrilligFunctionFailed { payload: Some(payload), .. } => {
            match payload {
                ResolvedAssertionPayload::Raw(raw) => {
                    let serialized = SerializedAssertionPayload {
                        selector: raw.selector.as_u64().to_string(),
                        data: raw.data.iter().map(|f| format!("0x{}", f.to_hex())).collect(),
                    };
                    (format!("Assertion failed"), Some(serialized))
                }
                ResolvedAssertionPayload::String(msg) => {
                    (format!("Assertion failed: {}", msg), None)
                }
            }
        }
        _ => (format!("{}", error), None),
    };

    let detail = ExecutionErrorDetail {
        message: message.clone(),
        raw_assertion_payload: payload,
    };

    let error_json = serde_json::to_vec(&detail).unwrap_or_else(|_| {
        // Fallback: just the message
        serde_json::to_vec(&ExecutionErrorDetail {
            message: message.clone(),
            raw_assertion_payload: None,
        }).unwrap()
    });

    CircuitError { _message: message, error_json }
}

/// Write error data to the FFI output buffer. Returns false (the FFI return value).
fn write_error_to_output(
    error: CircuitError,
    result_msgpack_ptr: *mut *mut c_uchar,
    result_msgpack_len: *mut usize,
) -> bool {
    let boxed = error.error_json.into_boxed_slice();
    unsafe {
        *result_msgpack_len = boxed.len();
        *result_msgpack_ptr = Box::into_raw(boxed) as *mut c_uchar;
    }
    false // Still indicates failure
}

// ============================================================================
// JSI-Optimized FFI (Zero-copy ArrayBuffer communication)
// ============================================================================

/// MessagePack/JSON helper to deserialize witness pairs
/// Currently accepts JSON from C++ layer (will migrate to MessagePack later)
fn msgpack_to_witness_map(msgpack_bytes: &[u8]) -> Result<WitnessMap<FieldElement>, String> {
    // Try JSON first (current C++ implementation passes JSON string as bytes)
    let pairs: Vec<(u32, String)> = match serde_json::from_slice(msgpack_bytes) {
        Ok(p) => p,
        Err(json_err) => {
            eprintln!("[msgpack_to_witness_map] ⚠️ JSON parsing failed: {}", json_err);
            // If JSON fails, try MessagePack (for future optimization)
            match rmp_serde::from_slice(msgpack_bytes) {
                Ok(p) => p,
                Err(msgpack_err) => {
                    return Err(format!(
                        "Failed to deserialize witness. JSON error: {}. MessagePack error: {}",
                        json_err, msgpack_err
                    ));
                }
            }
        }
    };

    let mut witness_map = WitnessMap::new();
    for (index, hex_value) in pairs {
        let value = FieldElement::from_hex(&hex_value)
            .ok_or_else(|| format!("Invalid hex value: {}", hex_value))?;
        witness_map.insert(Witness(index), value);
    }
    Ok(witness_map)
}

/// MessagePack/JSON helper to deserialize foreign call responses
/// Currently accepts JSON from C++ layer (will migrate to MessagePack later)
fn msgpack_to_foreign_call_result(msgpack_bytes: &[u8]) -> Result<ForeignCallResult<FieldElement>, String> {
    // Try JSON first (current C++ implementation passes JSON string as bytes)
    let json_value: serde_json::Value = match serde_json::from_slice(msgpack_bytes) {
        Ok(v) => v,
        Err(json_err) => {
            eprintln!("[msgpack_to_foreign_call_result] ⚠️ JSON parsing failed: {}", json_err);
            // If JSON fails, try MessagePack (for future optimization)
            match rmp_serde::from_slice(msgpack_bytes) {
                Ok(v) => v,
                Err(msgpack_err) => {
                    return Err(format!(
                        "Failed to deserialize responses. JSON error: {}. MessagePack error: {}",
                        json_err, msgpack_err
                    ));
                }
            }
        }
    };
    
    let array = json_value.as_array()
        .ok_or_else(|| "Expected array of responses".to_string())?;
    
    if array.is_empty() {
        return Ok(ForeignCallResult { values: Vec::new() });
    }
    
    let mut values = Vec::new();
    
    for (idx, element) in array.iter().enumerate() {
        match element {
            serde_json::Value::String(hex_str) => {
                let value = FieldElement::from_hex(hex_str)
                    .ok_or_else(|| format!("Invalid hex value: {}", hex_str))?;
                values.push(ForeignCallParam::Single(value));
            }
            serde_json::Value::Array(inner_array) => {
                let mut field_values = Vec::new();
                for (inner_idx, inner_elem) in inner_array.iter().enumerate() {
                    if let serde_json::Value::String(hex_str) = inner_elem {
                        let value = FieldElement::from_hex(hex_str)
                            .ok_or_else(|| format!("Invalid hex value at [{}][{}]: {}", idx, inner_idx, hex_str))?;
                        field_values.push(value);
                    } else {
                        return Err(format!("Expected string at [{}][{}]", idx, inner_idx));
                    }
                }
                values.push(ForeignCallParam::Array(field_values));
            }
            _ => {
                return Err(format!("Unexpected type at index {}: expected string or array", idx));
            }
        }
    }
    
    Ok(ForeignCallResult { values })
}

/// Execute protocol circuit with JSI (zero-copy)
#[no_mangle]
pub extern "C" fn acvm_exec_protocol_jsi(
    acir_ptr: *const c_uchar,
    acir_len: usize,
    witness_msgpack_ptr: *const c_uchar,
    witness_msgpack_len: usize,
    result_msgpack_ptr: *mut *mut c_uchar,
    result_msgpack_len: *mut usize,
) -> bool {
    // Validate pointers
    if acir_ptr.is_null() || witness_msgpack_ptr.is_null() 
        || result_msgpack_ptr.is_null() || result_msgpack_len.is_null() {
        eprintln!("[acvm_exec_protocol_jsi] ❌ ERROR: Null pointer");
        return false;
    }
    
    let result = std::panic::catch_unwind(|| {
        let t_start = std::time::Instant::now();
        
        // Zero-copy slice creation
        let acir_bytes = unsafe { std::slice::from_raw_parts(acir_ptr, acir_len) };
        let witness_msgpack = unsafe { std::slice::from_raw_parts(witness_msgpack_ptr, witness_msgpack_len) };
        
        // Deserialize witness from MessagePack (faster than JSON)
        let initial_witness = msgpack_to_witness_map(witness_msgpack)?;
        
        // Parse ACIR program
        let program = Program::deserialize_program(acir_bytes)
            .map_err(|e| format!("Failed to parse ACIR: {:?}", e))?;
        
        // Execute protocol circuit
        let blackbox_solver = Bn254BlackBoxSolver;
        let main_circuit = &program.functions[0];
        let mut acvm = ACVM::new(
            &blackbox_solver,
            &main_circuit.opcodes,
            initial_witness,
            &program.unconstrained_functions,
            &main_circuit.assert_messages,
        );
        
        // Solve loop (protocol circuits have no foreign calls, except noOp)
        loop {
            match acvm.solve() {
                ACVMStatus::Solved => break,
                ACVMStatus::RequiresForeignCall(fc) if fc.function == "noOp" => {
                    acvm.resolve_pending_foreign_call(ForeignCallResult { values: Vec::new() });
                }
                ACVMStatus::Failure(e) => return Err(format!("Execution failed: {:?}", e)),
                ACVMStatus::RequiresForeignCall(fc) => {
                    return Err(format!("Unexpected foreign call in protocol circuit: {}", fc.function));
                }
                _ => return Err("Unexpected ACVM status".to_string()),
            }
        }
        
        let witness = acvm.finalize();
        let duration_ms = t_start.elapsed().as_millis() as u64;
        // eprintln!("[acvm_exec_protocol_jsi] ✅ Execution completed in {}ms", duration_ms);
        
        // Convert witness to BINARY format (10-20x faster than hex strings!)
        let witness_binary = witness_map_to_binary(&witness);
        
        // Pack result as MessagePack: { witnessBinary: bytes, durationMs: number }
        #[derive(serde::Serialize)]
        struct ProtocolResult {
            #[serde(rename = "witnessBinary", with = "serde_bytes")]
            witness_binary: Vec<u8>,
            #[serde(rename = "durationMs")]
            duration_ms: u64,
        }
        
        let result = ProtocolResult {
            witness_binary,
            duration_ms,
        };
        
        // Use to_vec_named to create MessagePack maps (not tuples)
        let result_msgpack = rmp_serde::to_vec_named(&result)
            .map_err(|e| format!("Failed to serialize result: {}", e))?;
        
        Ok((result_msgpack, duration_ms))
    });
    
    match result {
        Ok(Ok((msgpack_data, _duration))) => {
            let boxed = msgpack_data.into_boxed_slice();
            unsafe {
                *result_msgpack_len = boxed.len();
                *result_msgpack_ptr = Box::into_raw(boxed) as *mut c_uchar;
            }
            true
        }
        Ok(Err(e)) => {
            eprintln!("[acvm_exec_protocol_jsi] ERROR: {}", e);
            false
        }
        Err(e) => {
            eprintln!("[acvm_exec_protocol_jsi] PANIC: {:?}", e);
            false
        }
    }
}

/// Begin user circuit execution with JSI (zero-copy)
#[no_mangle]
pub extern "C" fn acvm_begin_user_jsi(
    acir_ptr: *const c_uchar,
    acir_len: usize,
    witness_msgpack_ptr: *const c_uchar,
    witness_msgpack_len: usize,
    result_msgpack_ptr: *mut *mut c_uchar,
    result_msgpack_len: *mut usize,
) -> bool {
    if acir_ptr.is_null() || witness_msgpack_ptr.is_null() 
        || result_msgpack_ptr.is_null() || result_msgpack_len.is_null() {
        eprintln!("[acvm_begin_user_jsi] ❌ ERROR: Null pointer");
        return false;
    }
    
    let result = std::panic::catch_unwind(|| {
        let acir_bytes = unsafe { std::slice::from_raw_parts(acir_ptr, acir_len) };
        let witness_msgpack = unsafe { std::slice::from_raw_parts(witness_msgpack_ptr, witness_msgpack_len) };

        let initial_witness = msgpack_to_witness_map(witness_msgpack)
            .map_err(|e| CircuitError { _message: e.clone(), error_json: serde_json::to_vec(&ExecutionErrorDetail { message: e, raw_assertion_payload: None }).unwrap() })?;

        let program = Program::deserialize_program(acir_bytes)
            .map_err(|e| { let msg = format!("Failed to parse ACIR: {:?}", e); CircuitError { _message: msg.clone(), error_json: serde_json::to_vec(&ExecutionErrorDetail { message: msg, raw_assertion_payload: None }).unwrap() } })?;

        // Leak program and blackbox_solver to get 'static lifetimes (required by ACVM)
        let program_box = Box::new(program);
        let program_ref: &'static Program<FieldElement> = Box::leak(program_box);

        let blackbox_solver = Bn254BlackBoxSolver;
        let mut acvm = ACVM::new(
            Box::leak(Box::new(blackbox_solver)),
            &program_ref.functions[0].opcodes,
            initial_witness,
            &program_ref.unconstrained_functions,
            &program_ref.functions[0].assert_messages,
        );

        // Try to solve immediately
        let status = acvm.solve();

        let result = match status {
            ACVMStatus::Solved => {
                let witness_stack = acvm.finalize();

                let return_witness: Vec<u32> = program_ref.functions[0].return_values.0.iter().map(|w| w.witness_index()).collect();

                // Check if all return witnesses are present
                for idx in &return_witness {
                    let witness = Witness(*idx);
                    if !witness_stack.contains_key(&witness) {
                        eprintln!("[acvm_begin_user_jsi] ⚠️ WARNING: Return witness index {} NOT FOUND in witness stack!", idx);
                    }
                }

                // Convert witness to binary format (FAST!)
                let partial_witness_binary = witness_map_to_binary(&witness_stack);

                BeginOrResumeResult::Done {
                    done: true,
                    partial_witness_binary,
                    return_witness,
                }
            }
            ACVMStatus::RequiresForeignCall(foreign_call) => {
                let token = Uuid::new_v4().to_string();
                let requests = foreign_call_to_json(&foreign_call);

                let witness_stack = WitnessStack::default();
                let state = Box::new(ExecutionState {
                    program: unsafe { std::ptr::read(program_ref as *const _) },
                    _circuit_idx: 0,
                    acvm,
                    _witness_stack: witness_stack,
                });

                EXECUTIONS.lock().unwrap().insert(token.clone(), state);

                BeginOrResumeResult::Pending {
                    done: false,
                    token,
                    requests,
                }
            }
            ACVMStatus::Failure(error) => {
                eprintln!("[acvm_begin_user_jsi] ❌ Execution failed: {:?}", error);
                return Err(extract_circuit_error(error));
            }
            _ => {
                eprintln!("[acvm_begin_user_jsi] ❌ Unexpected ACVM status");
                let msg = "Unexpected ACVM status".to_string();
                return Err(CircuitError { _message: msg.clone(), error_json: serde_json::to_vec(&ExecutionErrorDetail { message: msg, raw_assertion_payload: None }).unwrap() });
            }
        };

        // Use to_vec_named to create MessagePack maps (not tuples) - critical for JS decoding!
        let result_msgpack = rmp_serde::to_vec_named(&result)
            .map_err(|e| { let msg = format!("Failed to serialize result: {}", e); CircuitError { _message: msg.clone(), error_json: serde_json::to_vec(&ExecutionErrorDetail { message: msg, raw_assertion_payload: None }).unwrap() } })?;

        Ok(result_msgpack)
    });

    match result {
        Ok(Ok(msgpack_data)) => {
            let boxed = msgpack_data.into_boxed_slice();
            unsafe {
                *result_msgpack_len = boxed.len();
                *result_msgpack_ptr = Box::into_raw(boxed) as *mut c_uchar;
            }
            true
        }
        Ok(Err(circuit_error)) => {
            eprintln!("[acvm_begin_user_jsi] ERROR (with detail)");
            write_error_to_output(circuit_error, result_msgpack_ptr, result_msgpack_len)
        }
        Err(e) => {
            eprintln!("[acvm_begin_user_jsi] PANIC: {:?}", e);
            false
        }
    }
}

/// Resume user circuit execution with JSI (zero-copy)
#[no_mangle]
pub extern "C" fn acvm_resume_user_jsi(
    token_ptr: *const c_char,
    responses_msgpack_ptr: *const c_uchar,
    responses_msgpack_len: usize,
    result_msgpack_ptr: *mut *mut c_uchar,
    result_msgpack_len: *mut usize,
) -> bool {
    if token_ptr.is_null() || responses_msgpack_ptr.is_null() 
        || result_msgpack_ptr.is_null() || result_msgpack_len.is_null() {
        eprintln!("[acvm_resume_user_jsi] ❌ ERROR: Null pointer");
        return false;
    }
    
    let result = std::panic::catch_unwind(|| {
        let token_cstr = unsafe { CStr::from_ptr(token_ptr) };
        let token = token_cstr.to_str()
            .map_err(|e| { let msg = format!("Invalid token string: {}", e); CircuitError { _message: msg.clone(), error_json: serde_json::to_vec(&ExecutionErrorDetail { message: msg, raw_assertion_payload: None }).unwrap() } })?;

        let responses_msgpack = unsafe { std::slice::from_raw_parts(responses_msgpack_ptr, responses_msgpack_len) };

        let mut executions = EXECUTIONS.lock().unwrap();
        let mut state = executions.remove(token)
            .ok_or_else(|| { let msg = "Invalid token: execution not found".to_string(); CircuitError { _message: msg.clone(), error_json: serde_json::to_vec(&ExecutionErrorDetail { message: msg, raw_assertion_payload: None }).unwrap() } })?;

        let responses = msgpack_to_foreign_call_result(responses_msgpack)
            .map_err(|e| CircuitError { _message: e.clone(), error_json: serde_json::to_vec(&ExecutionErrorDetail { message: e, raw_assertion_payload: None }).unwrap() })?;
        state.acvm.resolve_pending_foreign_call(responses);

        loop {
            match state.acvm.solve() {
                ACVMStatus::Solved => {
                    let witness_stack = state.acvm.finalize();

                    let main_circuit = &state.program.functions[0];
                    let return_witness: Vec<u32> = main_circuit.return_values.0.iter().map(|w| w.witness_index()).collect();

                    // Convert witness to binary format (FAST!)
                    let partial_witness_binary = witness_map_to_binary(&witness_stack);

                    let result = BeginOrResumeResult::Done {
                        done: true,
                        partial_witness_binary,
                        return_witness,
                    };

                    let result_msgpack = rmp_serde::to_vec_named(&result)
                        .map_err(|e| { let msg = format!("Failed to serialize result: {}", e); CircuitError { _message: msg.clone(), error_json: serde_json::to_vec(&ExecutionErrorDetail { message: msg, raw_assertion_payload: None }).unwrap() } })?;

                    return Ok(result_msgpack);
                }
                ACVMStatus::RequiresForeignCall(foreign_call) => {
                    let new_token = Uuid::new_v4().to_string();
                    let requests = foreign_call_to_json(&foreign_call);

                    executions.insert(new_token.clone(), state);

                    let result = BeginOrResumeResult::Pending {
                        done: false,
                        token: new_token,
                        requests,
                    };

                    let result_msgpack = rmp_serde::to_vec_named(&result)
                        .map_err(|e| { let msg = format!("Failed to serialize result: {}", e); CircuitError { _message: msg.clone(), error_json: serde_json::to_vec(&ExecutionErrorDetail { message: msg, raw_assertion_payload: None }).unwrap() } })?;

                    return Ok(result_msgpack);
                }
                ACVMStatus::Failure(error) => {
                    eprintln!("[acvm_resume_user_jsi] ❌ Execution failed: {:?}", error);
                    return Err(extract_circuit_error(error));
                }
                ACVMStatus::InProgress => {
                    let msg = "Unexpected InProgress state".to_string();
                    return Err(CircuitError { _message: msg.clone(), error_json: serde_json::to_vec(&ExecutionErrorDetail { message: msg, raw_assertion_payload: None }).unwrap() });
                }
                ACVMStatus::RequiresAcirCall(_) => {
                    let msg = "ACIR calls not yet supported".to_string();
                    return Err(CircuitError { _message: msg.clone(), error_json: serde_json::to_vec(&ExecutionErrorDetail { message: msg, raw_assertion_payload: None }).unwrap() });
                }
            }
        }
    });

    match result {
        Ok(Ok(msgpack_data)) => {
            let boxed = msgpack_data.into_boxed_slice();
            unsafe {
                *result_msgpack_len = boxed.len();
                *result_msgpack_ptr = Box::into_raw(boxed) as *mut c_uchar;
            }
            true
        }
        Ok(Err(circuit_error)) => {
            eprintln!("[acvm_resume_user_jsi] ERROR (with detail)");
            write_error_to_output(circuit_error, result_msgpack_ptr, result_msgpack_len)
        }
        Err(e) => {
            eprintln!("[acvm_resume_user_jsi] PANIC: {:?}", e);
            false
        }
    }
}

/// Free buffer allocated by JSI functions
#[no_mangle]
pub extern "C" fn acvm_free_buffer(ptr: *mut c_uchar, len: usize) {
    if !ptr.is_null() && len > 0 {
        unsafe {
            let _ = Box::from_raw(std::slice::from_raw_parts_mut(ptr, len));
        }
    }
}
