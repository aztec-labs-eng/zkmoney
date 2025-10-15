#![allow(clippy::not_unsafe_ptr_arg_deref)]

use std::ffi::{CStr, CString};
use std::os::raw::{c_char, c_uchar};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

// Re-export types via acvm/acir as needed. We keep this skeleton minimal for now.

#[derive(Serialize, Deserialize)]
struct ErrorObj {
    code: String,
    message: String,
}

fn json_error(code: &str, msg: &str) -> CString {
    let obj = serde_json::json!({ "error": ErrorObj { code: code.to_string(), message: msg.to_string() } });
    CString::new(obj.to_string()).unwrap()
}

fn json_ok<S: Serialize>(value: S) -> CString {
    CString::new(serde_json::to_string(&value).unwrap()).unwrap()
}

#[no_mangle]
pub extern "C" fn acvm_exec_protocol(
    acir_ptr: *const c_uchar,
    acir_len: usize,
    witness_json: *const c_char,
) -> *mut c_char {
    if acir_ptr.is_null() || witness_json.is_null() {
        return json_error("ARG", "null pointer").into_raw();
    }

    // TODO: parse ACIR, witness map, run ACVM with BN254 solver, measure duration
    let result = serde_json::json!({
        "witness": Vec::<(u32, String)>::new(),
        "durationMs": 0u64
    });
    json_ok(result).into_raw()
}

#[no_mangle]
pub extern "C" fn acvm_begin_user(
    acir_ptr: *const c_uchar,
    acir_len: usize,
    witness_json: *const c_char,
) -> *mut c_char {
    if acir_ptr.is_null() || witness_json.is_null() {
        return json_error("ARG", "null pointer").into_raw();
    }
    // TODO: run until first foreign-call batch; return pending with token or done
    let token = Uuid::new_v4().to_string();
    let result = serde_json::json!({
        "done": false,
        "token": token,
        "requests": [] as [serde_json::Value; 0]
    });
    json_ok(result).into_raw()
}

#[no_mangle]
pub extern "C" fn acvm_resume_user(
    token_cstr: *const c_char,
    responses_json: *const c_char,
) -> *mut c_char {
    if token_cstr.is_null() || responses_json.is_null() {
        return json_error("ARG", "null pointer").into_raw();
    }
    // TODO: resume and potentially finish
    let result = serde_json::json!({
        "done": true,
        "partialWitness": [] as [(u32, String); 0],
        "returnWitness": [] as [u32; 0]
    });
    json_ok(result).into_raw()
}

#[no_mangle]
pub extern "C" fn acvm_free_cstr(s: *mut c_char) {
    if s.is_null() { return; }
    unsafe { let _ = CString::from_raw(s); }
}


