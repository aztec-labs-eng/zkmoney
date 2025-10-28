#![allow(clippy::not_unsafe_ptr_arg_deref)]

use std::collections::HashMap;
use std::ffi::{CStr, CString};
use std::os::raw::{c_char, c_uchar};
use std::sync::Mutex;

use acvm::acir::circuit::Program;
use acvm::acir::native_types::{Witness, WitnessMap, WitnessStack};
use acvm::brillig_vm::brillig::{ForeignCallParam, ForeignCallResult};
use acvm::pwg::{ForeignCallWaitInfo, ACVMStatus, ACVM};
use acvm::{AcirField, FieldElement};
use bn254_blackbox_solver::Bn254BlackBoxSolver;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

// ============================================================================
// Debug Logging (only in debug builds)
// ============================================================================

/// Debug logging macro - only active in debug builds
/// In release builds, these are completely removed (zero runtime cost)
#[cfg(debug_assertions)]
macro_rules! debug_log {
    ($($arg:tt)*) => {
        debug_log!($($arg)*);
    };
}

#[cfg(not(debug_assertions))]
macro_rules! debug_log {
    ($($arg:tt)*) => {};
}

// ============================================================================
// Types & Error Handling
// ============================================================================

#[derive(Serialize, Deserialize)]
struct ErrorObj {
    code: String,
    message: String,
}

#[derive(Serialize, Deserialize)]
struct OracleRequest {
    name: String,
    args: Vec<Vec<String>>,
}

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
        #[serde(rename = "partialWitness")]
        partial_witness: Vec<(u32, String)>,
        #[serde(rename = "returnWitness")]
        return_witness: Vec<u32>,
    },
}

fn json_error(code: &str, msg: &str) -> CString {
    let obj = serde_json::json!({ "error": ErrorObj { code: code.to_string(), message: msg.to_string() } });
    CString::new(obj.to_string()).unwrap()
}

fn json_ok<S: Serialize>(value: S) -> CString {
    CString::new(serde_json::to_string(&value).unwrap()).unwrap()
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

fn witness_map_to_json(witness_map: &WitnessMap<FieldElement>) -> Vec<(u32, String)> {
    let mut result = Vec::new();
    for (witness, value) in witness_map.clone().into_iter() {
        result.push((witness.witness_index(), format!("0x{}", value.to_hex())));
    }
    result
}

fn json_to_witness_map(json_str: &str) -> Result<WitnessMap<FieldElement>, String> {
    let pairs: Vec<(u32, String)> =
        serde_json::from_str(json_str).map_err(|e| format!("Failed to parse witness JSON: {}", e))?;

    let mut witness_map = WitnessMap::new();
    for (index, hex_value) in pairs {
        let value = FieldElement::from_hex(&hex_value)
            .ok_or_else(|| format!("Invalid hex value: {}", hex_value))?;
        witness_map.insert(Witness(index), value);
    }
    Ok(witness_map)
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

fn json_to_foreign_call_result(responses_json: &str) -> Result<ForeignCallResult<FieldElement>, String> {
    debug_log!("[ACVM Rust] Parsing responses JSON: {}", responses_json);
    
    // Parse as generic JSON Value to handle any format
    let json_value: serde_json::Value = serde_json::from_str(responses_json)
        .map_err(|e| format!("Failed to parse JSON: {}", e))?;
    
    // Must be an array
    let array = json_value.as_array()
        .ok_or_else(|| "Expected array of responses".to_string())?;
    
    debug_log!("[ACVM Rust] Array with {} elements", array.len());
    
    // Handle empty array
    if array.is_empty() {
        debug_log!("[ACVM Rust] Empty response");
        return Ok(ForeignCallResult { values: Vec::new() });
    }
    
    let mut values = Vec::new();
    
    for (idx, element) in array.iter().enumerate() {
        match element {
            serde_json::Value::String(hex_str) => {
                // Single string value
                debug_log!("[ACVM Rust] Element {}: Single value: {}", idx, hex_str);
                let value = FieldElement::from_hex(hex_str)
                    .ok_or_else(|| format!("Invalid hex value: {}", hex_str))?;
                values.push(ForeignCallParam::Single(value));
            }
            serde_json::Value::Array(inner_array) => {
                // Array of values - ALWAYS keep as array (Brillig VM expects arrays to stay arrays)
                debug_log!("[ACVM Rust] Element {}: Array with {} values", idx, inner_array.len());
                
                // Parse all array elements into field values
                let mut field_values = Vec::new();
                for (inner_idx, inner_elem) in inner_array.iter().enumerate() {
                    if let serde_json::Value::String(hex_str) = inner_elem {
                        let value = FieldElement::from_hex(hex_str)
                            .ok_or_else(|| format!("Invalid hex value at [{}][{}]: {}", idx, inner_idx, hex_str))?;
                        field_values.push(value);
                        debug_log!("[ACVM Rust]   [{}]: 0x{}", inner_idx, value.to_hex());
                    } else {
                        return Err(format!("Expected string at [{}][{}]", idx, inner_idx));
                    }
                }
                
                debug_log!("[ACVM Rust]   → Keeping as ForeignCallParam::Array (length={})", field_values.len());
                values.push(ForeignCallParam::Array(field_values));
            }
            _ => {
                return Err(format!("Unexpected type at index {}: expected string or array", idx));
            }
        }
    }
    
    debug_log!("[ACVM Rust] ✅ Parsed {} foreign call params", values.len());
    
    // Log the exact structure being sent to Brillig VM (debug only)
    #[cfg(debug_assertions)]
    {
        for (i, param) in values.iter().enumerate() {
            match param {
                ForeignCallParam::Single(v) => {
                    debug_log!("[ACVM Rust]   Param[{}]: Single(0x{})", i, v.to_hex());
                }
                ForeignCallParam::Array(arr) => {
                    debug_log!("[ACVM Rust]   Param[{}]: Array with {} values", i, arr.len());
                    for (j, v) in arr.iter().enumerate() {
                        debug_log!("[ACVM Rust]     [{}]: 0x{}", j, v.to_hex());
                    }
                }
            }
        }
    }
    
    Ok(ForeignCallResult { values })
}

// ============================================================================
// ACVM Execution Loop
// ============================================================================

// ============================================================================
// FFI Functions
// ============================================================================

#[no_mangle]
pub extern "C" fn acvm_exec_protocol(
    acir_ptr: *const c_uchar,
    acir_len: usize,
    witness_json: *const c_char,
) -> *mut c_char {
    debug_log!("[ACVM Rust] [protocol] ▶️ acvm_exec_protocol called (acir_len={})", acir_len);
    if acir_ptr.is_null() || witness_json.is_null() {
        debug_log!("[ACVM Rust] [protocol] ❌ Null pointer arguments");
        return json_error("ARG", "null pointer").into_raw();
    }

    let acir_bytes = unsafe { std::slice::from_raw_parts(acir_ptr, acir_len) };
    let witness_json_str = unsafe { CStr::from_ptr(witness_json).to_str().unwrap() };
    debug_log!(
        "[ACVM Rust] [protocol] Witness JSON length: {}",
        witness_json_str.len()
    );

    let start_time = std::time::Instant::now();

    // Parse program
    debug_log!("[ACVM Rust] [protocol] Parsing ACIR program...");
    let program = match Program::deserialize_program(acir_bytes) {
        Ok(p) => p,
        Err(e) => {
            debug_log!("[ACVM Rust] [protocol] ❌ Failed to parse ACIR: {:?}", e);
            return json_error("PARSE", &format!("Failed to parse ACIR: {:?}", e)).into_raw()
        }
    };

    // Parse initial witness
    let initial_witness = match json_to_witness_map(witness_json_str) {
        Ok(w) => {
            debug_log!("[ACVM Rust] [protocol] ✅ Parsed initial witness ({} entries)", w.clone().into_iter().count());
            w
        }
        Err(e) => {
            debug_log!("[ACVM Rust] [protocol] ❌ Failed to parse witness: {}", e);
            return json_error("WITNESS", &e).into_raw()
        }
    };

    // Execute (protocol circuits don't have foreign calls)
    let blackbox_solver = Bn254BlackBoxSolver(false);
    let main_circuit = &program.functions[0];
    
    let mut acvm = ACVM::new(
        &blackbox_solver,
        &main_circuit.opcodes,
        initial_witness,
        &program.unconstrained_functions,
        &main_circuit.assert_messages,
    );

    loop {
        match acvm.solve() {
            ACVMStatus::Solved => {
                debug_log!("[ACVM Rust] [protocol] ✅ Solved");
                break
            }
            ACVMStatus::InProgress => {
                debug_log!("[ACVM Rust] [protocol] ⚠️ Unexpected InProgress state");
                return json_error("EXEC", "Unexpected InProgress state").into_raw();
            }
            ACVMStatus::Failure(error) => {
                debug_log!("[ACVM Rust] [protocol] ❌ Execution failed: {:?}", error);
                return json_error("EXEC", &format!("Execution failed: {:?}", error)).into_raw();
            }
            ACVMStatus::RequiresForeignCall(foreign_call) => {
                // Protocol circuits are not expected to perform foreign calls.
                // However, some builds may include a no-op debug oracle. Handle it locally.
                let name = foreign_call.function.as_str();
                debug_log!("[ACVM Rust] [protocol] ⏸️ RequiresForeignCall: {}", name);
                if name == "noOp" {
                    let result = ForeignCallResult { values: Vec::new() };
                    debug_log!("[ACVM Rust] [protocol]   → Resolving noOp locally");
                    acvm.resolve_pending_foreign_call(result);
                    continue;
                }
                debug_log!(
                    "[ACVM Rust] [protocol] ❌ Unsupported foreign call in protocol: {}",
                    name
                );
                return json_error(
                    "EXEC",
                    &format!("Protocol circuit requested unsupported foreign call: {}", name),
                )
                .into_raw();
            }
            ACVMStatus::RequiresAcirCall(_) => {
                debug_log!("[ACVM Rust] [protocol] ❌ ACIR calls not supported in protocol mode");
                return json_error("EXEC", "ACIR calls not supported in protocol mode").into_raw();
            }
        }
    }

    let witness = acvm.finalize();
    let witness_len = witness.clone().into_iter().count();
    debug_log!("[ACVM Rust] [protocol] 🧮 Final witness entries: {}", witness_len);
    let witness_json = witness_map_to_json(&witness);
    let duration_ms = start_time.elapsed().as_millis() as u64;

    let result = serde_json::json!({
        "witness": witness_json,
        "durationMs": duration_ms
    });
    debug_log!(
        "[ACVM Rust] [protocol] 🏁 Completed in {} ms (witness entries: {})",
        duration_ms,
        witness_len
    );
    json_ok(result).into_raw()
}

#[no_mangle]
pub extern "C" fn acvm_begin_user(
    acir_ptr: *const c_uchar,
    acir_len: usize,
    witness_json: *const c_char,
) -> *mut c_char {
    debug_log!("[ACVM Rust] ========== BEGIN CALLED ==========");
    
    if acir_ptr.is_null() || witness_json.is_null() {
        debug_log!("[ACVM Rust] ERROR: Null pointer arguments");
        return json_error("ARG", "null pointer").into_raw();
    }

    let acir_bytes = unsafe { std::slice::from_raw_parts(acir_ptr, acir_len) };
    let witness_json_str = unsafe { CStr::from_ptr(witness_json).to_str().unwrap() };
    
    debug_log!("[ACVM Rust] ACIR bytes length: {}", acir_len);
    debug_log!("[ACVM Rust] Witness JSON length: {}", witness_json_str.len());

    // Parse program
    debug_log!("[ACVM Rust] Parsing ACIR program...");
    let program = match Program::deserialize_program(acir_bytes) {
        Ok(p) => {
            debug_log!("[ACVM Rust] ✅ Program parsed: {} functions", p.functions.len());
            p
        },
        Err(e) => {
            debug_log!("[ACVM Rust] ❌ ERROR: Failed to parse ACIR: {:?}", e);
            return json_error("PARSE", &format!("Failed to parse ACIR: {:?}", e)).into_raw();
        }
    };

    // Parse initial witness
    debug_log!("[ACVM Rust] Parsing initial witness...");
    let initial_witness = match json_to_witness_map(witness_json_str) {
        Ok(w) => {
            debug_log!("[ACVM Rust] ✅ Witness parsed");
            w
        },
        Err(e) => {
            debug_log!("[ACVM Rust] ❌ ERROR: Failed to parse witness: {}", e);
            return json_error("WITNESS", &e).into_raw();
        }
    };

    // Create ACVM instance
    debug_log!("[ACVM Rust] Creating ACVM instance...");
    let blackbox_solver = Bn254BlackBoxSolver(false);
    
    // We need to leak the program and functions to get 'static lifetime for ACVM
    let program_box = Box::new(program);
    let program_ref: &'static Program<FieldElement> = Box::leak(program_box);
    
    let mut acvm = ACVM::new(
        Box::leak(Box::new(blackbox_solver)),
        &program_ref.functions[0].opcodes,
        initial_witness,
        &program_ref.unconstrained_functions,
        &program_ref.functions[0].assert_messages,
    );

    // Start execution
    debug_log!("[ACVM Rust] Starting circuit execution...");
    match acvm.solve() {
        ACVMStatus::Solved => {
            debug_log!("[ACVM Rust] ✅ SOLVED - Execution complete immediately!");
            
            // Completed immediately without foreign calls
            let witness = acvm.finalize();
            let witness_json = witness_map_to_json(&witness);
            debug_log!("[ACVM Rust] Witness entries: {}", witness_json.len());
            
            // Extract return witness indices
            let return_indices: Vec<u32> = program_ref.functions[0]
                .return_values
                .0
                .iter()
                .map(|w| w.witness_index())
                .collect();
            debug_log!("[ACVM Rust] Return indices: {:?}", return_indices);

            let result = BeginOrResumeResult::Done {
                done: true,
                partial_witness: witness_json,
                return_witness: return_indices,
            };
            debug_log!("[ACVM Rust] Returning DONE result");
            json_ok(result).into_raw()
        }
        ACVMStatus::RequiresForeignCall(foreign_call) => {
            debug_log!("[ACVM Rust] ⏸️ PAUSED - Requires foreign call: {}", foreign_call.function);
            
            // Store state and return requests
            let token = Uuid::new_v4().to_string();
            let requests = foreign_call_to_json(&foreign_call);
            debug_log!("[ACVM Rust] Token: {}", token);
            debug_log!("[ACVM Rust] Requests: {} oracles", requests.len());

            let state = ExecutionState {
                program: unsafe { std::ptr::read(program_ref as *const _) },
                _circuit_idx: 0,
                acvm,
                _witness_stack: WitnessStack::default(),
            };

            EXECUTIONS.lock().unwrap().insert(token.clone(), Box::new(state));
            debug_log!("[ACVM Rust] State stored");

            let result = BeginOrResumeResult::Pending {
                done: false,
                token,
                requests,
            };
            debug_log!("[ACVM Rust] Returning PENDING result");
            json_ok(result).into_raw()
        }
        ACVMStatus::Failure(error) => {
            debug_log!("[ACVM Rust] ❌ FAILURE: {:?}", error);
            json_error("EXEC", &format!("Execution failed: {:?}", error)).into_raw()
        }
        ACVMStatus::InProgress => {
            debug_log!("[ACVM Rust] ❌ ERROR: Unexpected InProgress state");
            json_error("EXEC", "Unexpected InProgress state").into_raw()
        }
        ACVMStatus::RequiresAcirCall(_) => {
            debug_log!("[ACVM Rust] ❌ ERROR: ACIR calls not supported");
            json_error("EXEC", "ACIR calls not yet supported").into_raw()
        }
    }
}

#[no_mangle]
pub extern "C" fn acvm_resume_user(
    token_cstr: *const c_char,
    responses_json: *const c_char,
) -> *mut c_char {
    debug_log!("[ACVM Rust] ========== RESUME CALLED ==========");
    
    if token_cstr.is_null() || responses_json.is_null() {
        debug_log!("[ACVM Rust] ERROR: Null pointer arguments");
        return json_error("ARG", "null pointer").into_raw();
    }

    let token = unsafe { CStr::from_ptr(token_cstr).to_str().unwrap() };
    let responses_json_str = unsafe { CStr::from_ptr(responses_json).to_str().unwrap() };
    
    debug_log!("[ACVM Rust] Token: {}", token);
    debug_log!("[ACVM Rust] Responses JSON length: {}", responses_json_str.len());

    // Retrieve execution state
    let mut state = {
        let mut executions = EXECUTIONS.lock().unwrap();
        debug_log!("[ACVM Rust] Active executions before retrieve: {}", executions.len());
        match executions.remove(token) {
            Some(s) => {
                debug_log!("[ACVM Rust] ✅ State retrieved successfully");
                s
            },
            None => {
                debug_log!("[ACVM Rust] ❌ ERROR: Token not found in state");
                return json_error("TOKEN", "Invalid or expired token").into_raw();
            }
        }
    };

    // Parse responses
    debug_log!("[ACVM Rust] Parsing foreign call responses...");
    let foreign_call_result = match json_to_foreign_call_result(responses_json_str) {
        Ok(r) => {
            debug_log!("[ACVM Rust] ✅ Responses parsed: {} params", r.values.len());
            r
        },
        Err(e) => {
            debug_log!("[ACVM Rust] ❌ ERROR: Failed to parse responses: {}", e);
            return json_error("RESPONSE", &e).into_raw();
        }
    };

    // Resume execution
    debug_log!("[ACVM Rust] Resolving foreign call...");
    state.acvm.resolve_pending_foreign_call(foreign_call_result);

    debug_log!("[ACVM Rust] Entering solve loop...");
    loop {
        debug_log!("[ACVM Rust] Calling acvm.solve()...");
        match state.acvm.solve() {
            ACVMStatus::Solved => {
                debug_log!("[ACVM Rust] ✅ SOLVED - Execution complete!");
                
                // Execution complete
                let witness = state.acvm.finalize();
                let witness_json = witness_map_to_json(&witness);
                debug_log!("[ACVM Rust] Witness entries: {}", witness_json.len());
                
                // Extract return witness indices
                let return_indices: Vec<u32> = state.program.functions[0]
                    .return_values
                    .0
                    .iter()
                    .map(|w| w.witness_index())
                    .collect();
                // debug_log!("[ACVM Rust] Return indices: {:?}", return_indices);

                let result = BeginOrResumeResult::Done {
                    done: true,
                    partial_witness: witness_json,
                    return_witness: return_indices,
                };
                
                let json_result = json_ok(result);
                debug_log!("[ACVM Rust] Returning DONE result");
                return json_result.into_raw();
            }
            ACVMStatus::RequiresForeignCall(foreign_call) => {
                debug_log!("[ACVM Rust] ⏸️ PAUSED - Requires foreign call: {}", foreign_call.function);
                
                // Need more oracle calls - store state again
                let new_token = Uuid::new_v4().to_string();
                let requests = foreign_call_to_json(&foreign_call);
                debug_log!("[ACVM Rust] New token: {}", new_token);
                debug_log!("[ACVM Rust] Requests: {} oracles", requests.len());

                EXECUTIONS.lock().unwrap().insert(new_token.clone(), state);
                debug_log!("[ACVM Rust] State stored for next resume");

                let result = BeginOrResumeResult::Pending {
                    done: false,
                    token: new_token,
                    requests,
                };
                
                let json_result = json_ok(result);
                debug_log!("[ACVM Rust] Returning PENDING result");
                return json_result.into_raw();
            }
            ACVMStatus::Failure(error) => {
                debug_log!("[ACVM Rust] ❌ FAILURE: {:?}", error);
                return json_error("EXEC", &format!("Execution failed: {:?}", error)).into_raw();
            }
            ACVMStatus::InProgress => {
                debug_log!("[ACVM Rust] ❌ ERROR: Unexpected InProgress state");
                return json_error("EXEC", "Unexpected InProgress state").into_raw();
            }
            ACVMStatus::RequiresAcirCall(_) => {
                debug_log!("[ACVM Rust] ❌ ERROR: ACIR calls not supported");
                return json_error("EXEC", "ACIR calls not yet supported").into_raw();
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn acvm_free_cstr(s: *mut c_char) {
    if s.is_null() {
        return;
    }
    unsafe {
        let _ = CString::from_raw(s);
    }
}
