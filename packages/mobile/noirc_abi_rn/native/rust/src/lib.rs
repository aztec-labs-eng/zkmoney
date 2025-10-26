#![allow(clippy::not_unsafe_ptr_arg_deref)]

use std::ffi::{CStr, CString};
use std::os::raw::c_char;
use std::collections::BTreeMap;

use acir::native_types::{Witness, WitnessMap, WitnessStack};
use acir::AcirField;
use acvm::FieldElement;
use noirc_abi::{Abi, AbiErrorType, input_parser::{InputValue, json::JsonTypes}, display_abi_error};
use serde::{Deserialize, Serialize};
use iter_extended::try_btree_map;

// ============================================================================
// Types & Error Handling
// ============================================================================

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

// ============================================================================
// Witness Serialization
// ============================================================================

/// Serializes a witness map to a binary format
/// Input: JSON string of witness map as array of [index, hex_value] pairs
/// Output: Base64-encoded binary witness data
#[no_mangle]
pub extern "C" fn noirc_abi_serialize_witness(witness_json: *const c_char) -> *mut c_char {
    if witness_json.is_null() {
        return json_error("ARG", "null pointer").into_raw();
    }

    let witness_json_str = unsafe {
        match CStr::from_ptr(witness_json).to_str() {
            Ok(s) => s,
            Err(_) => return json_error("UTF8", "Invalid UTF-8").into_raw(),
        }
    };

    // Parse witness map from JSON
    let pairs: Vec<(u32, String)> = match serde_json::from_str(witness_json_str) {
        Ok(p) => p,
        Err(e) => return json_error("PARSE", &format!("Failed to parse witness JSON: {}", e)).into_raw(),
    };

    let mut witness_map = WitnessMap::new();
    for (index, hex_value) in pairs {
        let value = match FieldElement::from_hex(&hex_value) {
            Some(v) => v,
            None => return json_error("HEX", &format!("Invalid hex value: {}", hex_value)).into_raw(),
        };
        witness_map.insert(Witness(index), value);
    }

    // Convert to WitnessStack and serialize
    let witness_stack: WitnessStack<FieldElement> = witness_map.into();
    let serialized = match witness_stack.serialize() {
        Ok(bytes) => bytes,
        Err(e) => return json_error("SERIALIZE", &format!("Failed to serialize: {:?}", e)).into_raw(),
    };

    // Encode as base64
    use base64::Engine;
    let base64_str = base64::engine::general_purpose::STANDARD.encode(&serialized);
    
    json_ok(serde_json::json!({ "data": base64_str })).into_raw()
}

// ============================================================================
// ABI Decoding Error
// ============================================================================

/// Decodes an error from assertion payload
/// Input: JSON with { selector: string, data: string[] }
/// Output: JSON with decoded error message
#[no_mangle]
pub extern "C" fn noirc_abi_decode_error(
    abi_json: *const c_char,
    payload_json: *const c_char,
) -> *mut c_char {
    if abi_json.is_null() || payload_json.is_null() {
        return json_error("ARG", "null pointer").into_raw();
    }

    let abi_json_str = unsafe {
        match CStr::from_ptr(abi_json).to_str() {
            Ok(s) => s,
            Err(_) => return json_error("UTF8", "Invalid UTF-8 in ABI").into_raw(),
        }
    };

    let payload_json_str = unsafe {
        match CStr::from_ptr(payload_json).to_str() {
            Ok(s) => s,
            Err(_) => return json_error("UTF8", "Invalid UTF-8 in payload").into_raw(),
        }
    };

    // Parse ABI
    let mut abi: Abi = match serde_json::from_str(abi_json_str) {
        Ok(a) => a,
        Err(e) => return json_error("ABI_PARSE", &format!("Failed to parse ABI: {}", e)).into_raw(),
    };

    // Parse payload
    #[derive(Deserialize)]
    struct Payload {
        selector: String,
        data: Vec<String>,
    }

    let payload: Payload = match serde_json::from_str(payload_json_str) {
        Ok(p) => p,
        Err(e) => return json_error("PAYLOAD_PARSE", &format!("Failed to parse payload: {}", e)).into_raw(),
    };

    // Convert hex strings to FieldElements
    let error_data: Vec<FieldElement> = match payload.data
        .iter()
        .map(|hex_str| FieldElement::from_hex(hex_str))
        .collect::<Option<Vec<_>>>() {
            Some(data) => data,
            None => return json_error("HEX", "Invalid hex in error data").into_raw(),
        };

    // Find error type by selector
    // Parse selector string to u64 and create ErrorSelector
    let selector_u64 = match payload.selector.parse::<u64>() {
        Ok(val) => val,
        Err(_) => return json_error("SELECTOR", &format!("Invalid selector format: {}", payload.selector)).into_raw(),
    };
    let error_selector = acir::circuit::ErrorSelector::new(selector_u64);
    
    let error_type = match abi.error_types.remove(&error_selector) {
        Some(et) => et,
        None => return json_error("SELECTOR", &format!("Unknown error selector: {}", payload.selector)).into_raw(),
    };

    // Decode based on error type
    let message = match error_type {
        AbiErrorType::FmtString { .. } => {
            display_abi_error(&error_data, error_type).to_string()
        }
        AbiErrorType::Custom(typ) => {
            match noirc_abi::decode_value(&mut error_data.into_iter(), &typ) {
                Ok(input_value) => {
                    match JsonTypes::try_from_input_value(&input_value, &typ) {
                        Ok(json_types) => {
                            match serde_json::to_string(&json_types) {
                                Ok(s) => s,
                                Err(_) => format!("Custom error (failed to serialize)")
                            }
                        }
                        Err(_) => format!("Custom error (failed to convert)")
                    }
                }
                Err(_) => format!("Custom error (failed to decode)")
            }
        }
        AbiErrorType::String { string } => string,
    };

    json_ok(serde_json::json!({ "message": message })).into_raw()
}

// ============================================================================
// ABI Encode/Decode
// ============================================================================

/// Encodes input values according to ABI
#[no_mangle]
pub extern "C" fn noirc_abi_encode(
    abi_json: *const c_char,
    inputs_json: *const c_char,
) -> *mut c_char {
    if abi_json.is_null() || inputs_json.is_null() {
        return json_error("ARG", "null pointer").into_raw();
    }

    let abi_json_str = unsafe {
        match CStr::from_ptr(abi_json).to_str() {
            Ok(s) => s,
            Err(_) => return json_error("UTF8", "Invalid UTF-8").into_raw(),
        }
    };

    let inputs_json_str = unsafe {
        match CStr::from_ptr(inputs_json).to_str() {
            Ok(s) => s,
            Err(_) => return json_error("UTF8", "Invalid UTF-8").into_raw(),
        }
    };

    let abi: Abi = match serde_json::from_str(abi_json_str) {
        Ok(a) => a,
        Err(e) => return json_error("ABI_PARSE", &format!("Failed to parse ABI: {}", e)).into_raw(),
    };

    let inputs: BTreeMap<String, JsonTypes> = match serde_json::from_str(inputs_json_str) {
        Ok(i) => i,
        Err(e) => return json_error("INPUT_PARSE", &format!("Failed to parse inputs: {}", e)).into_raw(),
    };

    // Convert JsonTypes to InputValue using the ABI
    let abi_map = abi.to_btree_map();
    let parsed_inputs: BTreeMap<String, InputValue> = match try_btree_map(abi_map, |(arg_name, abi_type)| {
        let value = inputs.get(&arg_name)
            .ok_or_else(|| format!("Missing argument: {}", arg_name))?;
        InputValue::try_from_json(value.clone(), &abi_type, &arg_name)
            .map(|input_value| (arg_name.clone(), input_value))
            .map_err(|e| format!("Failed to parse {}: {:?}", arg_name, e))
    }) {
        Ok(p) => p,
        Err(e) => return json_error("INPUT_CONVERT", &e).into_raw(),
    };

    // Use noirc_abi's encode method
    let witness_map = match abi.encode(&parsed_inputs, None) {
        Ok(w) => w,
        Err(e) => return json_error("ENCODE", &format!("Failed to encode: {:?}", e)).into_raw(),
    };

    // Convert to JSON array format
    let witness_json: Vec<(u32, String)> = witness_map
        .into_iter()
        .map(|(w, v)| (w.witness_index(), format!("0x{}", v.to_hex())))
        .collect();

    json_ok(witness_json).into_raw()
}

/// Decodes witness map according to ABI return type
#[no_mangle]
pub extern "C" fn noirc_abi_decode(
    abi_json: *const c_char,
    witness_json: *const c_char,
) -> *mut c_char {
    if abi_json.is_null() || witness_json.is_null() {
        return json_error("ARG", "null pointer").into_raw();
    }

    let abi_json_str = unsafe {
        match CStr::from_ptr(abi_json).to_str() {
            Ok(s) => s,
            Err(_) => return json_error("UTF8", "Invalid UTF-8").into_raw(),
        }
    };

    let witness_json_str = unsafe {
        match CStr::from_ptr(witness_json).to_str() {
            Ok(s) => s,
            Err(_) => return json_error("UTF8", "Invalid UTF-8").into_raw(),
        }
    };

    let abi: Abi = match serde_json::from_str(abi_json_str) {
        Ok(a) => a,
        Err(e) => return json_error("ABI_PARSE", &format!("Failed to parse ABI: {}", e)).into_raw(),
    };

    let pairs: Vec<(u32, String)> = match serde_json::from_str(witness_json_str) {
        Ok(p) => p,
        Err(e) => return json_error("WITNESS_PARSE", &format!("Failed to parse witness: {}", e)).into_raw(),
    };

    let mut witness_map = WitnessMap::new();
    for (index, hex_value) in pairs {
        let value = match FieldElement::from_hex(&hex_value) {
            Some(v) => v,
            None => return json_error("HEX", &format!("Invalid hex value: {}", hex_value)).into_raw(),
        };
        witness_map.insert(Witness(index), value);
    }

    // Use noirc_abi's decode method
    let (inputs, return_value) = match abi.decode(&witness_map) {
        Ok(d) => d,
        Err(e) => return json_error("DECODE", &format!("Failed to decode: {:?}", e)).into_raw(),
    };

    // Convert to JsonTypes
    let abi_types = abi.to_btree_map();
    let inputs_map: BTreeMap<String, JsonTypes> = match try_btree_map(inputs, |(key, value)| {
        JsonTypes::try_from_input_value(&value, &abi_types[&key])
            .map(|v| (key.clone(), v))
            .map_err(|e| format!("Failed to convert {}: {:?}", key, e))
    }) {
        Ok(m) => m,
        Err(e) => return json_error("CONVERT", &e).into_raw(),
    };

    let return_value_json = match return_value {
        Some(value) => {
            match abi.return_type.as_ref() {
                Some(ret_type) => {
                    match JsonTypes::try_from_input_value(&value, &ret_type.abi_type) {
                        Ok(v) => Some(v),
                        Err(_) => None,
                    }
                }
                None => None,
            }
        }
        None => None,
    };

    #[derive(Serialize)]
    struct InputsAndReturn {
        inputs: BTreeMap<String, JsonTypes>,
        return_value: Option<JsonTypes>,
    }

    let result = InputsAndReturn { inputs: inputs_map, return_value: return_value_json };

    // Convert to JSON
    let json_value = match serde_json::to_value(&result) {
        Ok(v) => v,
        Err(e) => return json_error("JSON", &format!("Failed to convert to JSON: {}", e)).into_raw(),
    };

    json_ok(json_value).into_raw()
}

// ============================================================================
// Memory Management
// ============================================================================

#[no_mangle]
pub extern "C" fn noirc_abi_free_cstr(s: *mut c_char) {
    if s.is_null() {
        return;
    }
    unsafe {
        let _ = CString::from_raw(s);
    }
}
