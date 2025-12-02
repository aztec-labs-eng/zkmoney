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

// ============================================================================
// JSI-Compatible FFI Functions (MessagePack-based)
// ============================================================================

use std::os::raw::c_uchar;

/// JSI: Serialize witness (MessagePack in, binary out)
/// Input: MessagePack-encoded witness map [[index, hex_string], ...]
/// Output: Raw binary witness data (NO base64!)
#[no_mangle]
pub extern "C" fn noirc_abi_serialize_witness_jsi(
    witness_msgpack: *const c_uchar,
    witness_len: usize,
    result_out: *mut *mut c_uchar,
    result_len_out: *mut usize,
) -> bool {
    if witness_msgpack.is_null() || result_out.is_null() || result_len_out.is_null() {
        return false;
    }

    // Read MessagePack data
    let msgpack_slice = unsafe { std::slice::from_raw_parts(witness_msgpack, witness_len) };
    
    // Deserialize from MessagePack
    let pairs: Vec<(u32, String)> = match rmp_serde::from_slice(msgpack_slice) {
        Ok(p) => p,
        Err(_) => return false,
    };

    // Build witness map
    let mut witness_map = WitnessMap::new();
    for (index, hex_value) in pairs {
        let value = match FieldElement::from_hex(&hex_value) {
            Some(v) => v,
            None => return false,
        };
        witness_map.insert(Witness(index), value);
    }

    // Convert to WitnessStack and serialize to binary
    let witness_stack: WitnessStack<FieldElement> = witness_map.into();
    let serialized = match witness_stack.serialize() {
        Ok(bytes) => bytes,
        Err(_) => return false,
    };

    // Return raw bytes (no base64 encoding!)
    let mut result_vec = serialized;
    result_vec.shrink_to_fit();
    let result_len = result_vec.len();
    let result_ptr = result_vec.as_mut_ptr();
    std::mem::forget(result_vec);

    unsafe {
        *result_out = result_ptr;
        *result_len_out = result_len;
    }

    true
}

/// Helper: Convert MessagePack value to serde_json::Value, handling binary blobs
fn msgpack_value_to_json_value(value: rmpv::Value) -> Result<serde_json::Value, String> {
    match value {
        // Binary blob (32 bytes) → Hex string (optimized path - NO HEX PARSING!)
        rmpv::Value::Binary(bytes) if bytes.len() == 32 => {
            let field = FieldElement::from_be_bytes_reduce(bytes.as_slice().try_into().unwrap());
            Ok(serde_json::Value::String(format!("0x{}", field.to_hex())))
        }
        // Hex string (legacy path)
        rmpv::Value::String(s) => Ok(serde_json::Value::String(s.into_str().unwrap())),
        // Integer
        rmpv::Value::Integer(i) => {
            if let Some(n) = i.as_u64() {
                Ok(serde_json::Value::Number(n.into()))
            } else if let Some(n) = i.as_i64() {
                Ok(serde_json::Value::Number(n.into()))
            } else {
                Err("Integer out of range".into())
            }
        }
        // Boolean
        rmpv::Value::Boolean(b) => Ok(serde_json::Value::Bool(b)),
        // Null
        rmpv::Value::Nil => Ok(serde_json::Value::Null),
        // Array
        rmpv::Value::Array(arr) => {
            let values: Result<Vec<_>, _> = arr.into_iter()
                .map(msgpack_value_to_json_value)
                .collect();
            Ok(serde_json::Value::Array(values?))
        }
        // Map/Object
        rmpv::Value::Map(map) => {
            let mut result = serde_json::Map::new();
            for (k, v) in map {
                if let rmpv::Value::String(key) = k {
                    result.insert(key.into_str().unwrap(), msgpack_value_to_json_value(v)?);
                }
            }
            Ok(serde_json::Value::Object(result))
        }
        _ => Err(format!("Unsupported MessagePack type: {:?}", value)),
    }
}

/// JSI: ABI encode (MessagePack in, MessagePack out)
/// Input: MessagePack-encoded ABI and inputs (with binary field elements!)
/// Output: MessagePack-encoded witness [[index, hex], ...]
#[no_mangle]
pub extern "C" fn noirc_abi_encode_jsi(
    abi_msgpack: *const c_uchar,
    abi_len: usize,
    inputs_msgpack: *const c_uchar,
    inputs_len: usize,
    result_out: *mut *mut c_uchar,
    result_len_out: *mut usize,
) -> bool {
    use std::time::Instant;
    
    if abi_msgpack.is_null() || inputs_msgpack.is_null() || result_out.is_null() || result_len_out.is_null() {
        return false;
    }

    let total_start = Instant::now();

    // Read MessagePack data
    let abi_slice = unsafe { std::slice::from_raw_parts(abi_msgpack, abi_len) };
    let inputs_slice = unsafe { std::slice::from_raw_parts(inputs_msgpack, inputs_len) };
    
    // 1. Deserialize ABI from MessagePack
    let t1 = Instant::now();
    let abi: Abi = match rmp_serde::from_slice(abi_slice) {
        Ok(a) => a,
        Err(_) => return false,
    };
    let abi_deserialize_ms = t1.elapsed().as_millis();

    // 2. Deserialize inputs from MessagePack (handles binary blobs!)
    let t2 = Instant::now();
    let inputs_raw: rmpv::Value = match rmpv::decode::read_value(&mut &inputs_slice[..]) {
        Ok(v) => v,
        Err(_) => return false,
    };
    
    // Convert MessagePack value to serde_json::Value (handles binary → hex conversion)
    let json_value = match msgpack_value_to_json_value(inputs_raw) {
        Ok(jv) => jv,
        Err(_) => return false,
    };
    
    // Convert serde_json::Value to JsonTypes (via serde)
    let inputs: BTreeMap<String, JsonTypes> = match serde_json::from_value(json_value) {
        Ok(i) => i,
        Err(_) => return false,
    };
    let inputs_deserialize_ms = t2.elapsed().as_millis();

    // 3. Convert JsonTypes to InputValue using the ABI
    let t3 = Instant::now();
    let abi_map = abi.to_btree_map();
    let parsed_inputs: BTreeMap<String, InputValue> = match try_btree_map(abi_map, |(arg_name, abi_type)| {
        let value = inputs.get(&arg_name)
            .ok_or_else(|| format!("Missing argument: {}", arg_name))?;
        InputValue::try_from_json(value.clone(), &abi_type, &arg_name)
            .map(|input_value| (arg_name.clone(), input_value))
            .map_err(|e| format!("Failed to parse {}: {:?}", arg_name, e))
    }) {
        Ok(p) => p,
        Err(_) => return false,
    };
    let input_convert_ms = t3.elapsed().as_millis();

    // 4. Encode to witness map
    let t4 = Instant::now();
    let witness_map = match abi.encode(&parsed_inputs, None) {
        Ok(w) => w,
        Err(_) => return false,
    };
    let abi_encode_ms = t4.elapsed().as_millis();

    // 5. Convert WitnessMap to binary format (FAST! - same as abiDecodeJSI input)
    // Format: [u32 index (big-endian), 32-byte field element]*
    let t5 = Instant::now();
    let mut witness_binary = Vec::new();
    for (witness, field) in witness_map.into_iter() {
        // Write u32 index (big-endian)
        witness_binary.extend_from_slice(&witness.witness_index().to_be_bytes());
        // Write 32-byte field element (big-endian)
        witness_binary.extend_from_slice(&field.to_be_bytes());
    }
    let witness_convert_ms = t5.elapsed().as_millis();

    // 6. Wrap binary in MessagePack (FAST! - no string encoding)
    let t6 = Instant::now();
    let msgpack_result = match rmp_serde::to_vec(&witness_binary) {
        Ok(bytes) => bytes,
        Err(_) => return false,
    };
    let msgpack_serialize_ms = t6.elapsed().as_millis();

    let total_ms = total_start.elapsed().as_millis();

    // Log performance breakdown
    eprintln!("[noirc_abi_encode_jsi] PERF: total={}ms | abi_deser={}ms inputs_deser={}ms input_convert={}ms abi_encode={}ms witness_convert={}ms msgpack_ser={}ms",
        total_ms, abi_deserialize_ms, inputs_deserialize_ms, input_convert_ms, abi_encode_ms, witness_convert_ms, msgpack_serialize_ms);

    // Return MessagePack bytes
    let mut result_vec = msgpack_result;
    result_vec.shrink_to_fit();
    let result_len = result_vec.len();
    let result_ptr = result_vec.as_mut_ptr();
    std::mem::forget(result_vec);

    unsafe {
        *result_out = result_ptr;
        *result_len_out = result_len;
    }

    true
}

/// JSI: ABI decode (MessagePack in, MessagePack out)
/// Input: MessagePack-encoded ABI and witness
/// Output: MessagePack-encoded {inputs, return_value}
#[no_mangle]
pub extern "C" fn noirc_abi_decode_jsi(
    abi_msgpack: *const c_uchar,
    abi_len: usize,
    witness_msgpack: *const c_uchar,
    witness_len: usize,
    result_out: *mut *mut c_uchar,
    result_len_out: *mut usize,
) -> bool {
    use std::time::Instant;
    
    if abi_msgpack.is_null() || witness_msgpack.is_null() || result_out.is_null() || result_len_out.is_null() {
        return false;
    }

    let total_start = Instant::now();

    // Read MessagePack data
    let abi_slice = unsafe { std::slice::from_raw_parts(abi_msgpack, abi_len) };
    let witness_slice = unsafe { std::slice::from_raw_parts(witness_msgpack, witness_len) };
    
    // 1. Deserialize from MessagePack
    let t1 = Instant::now();
    let abi: Abi = match rmp_serde::from_slice(abi_slice) {
        Ok(a) => a,
        Err(_) => return false,
    };
    let abi_deserialize_ms = t1.elapsed().as_millis();

    // 2. Deserialize binary witness data (MessagePack wraps a Uint8Array)
    let t2 = Instant::now();
    let witness_binary: Vec<u8> = match rmp_serde::from_slice(witness_slice) {
        Ok(w) => w,
        Err(_) => return false,
    };
    let witness_deserialize_ms = t2.elapsed().as_millis();

    // 3. Parse binary format: [u32 index (big-endian), [u8; 32] field]*
    let t3 = Instant::now();
    let mut witness_map = WitnessMap::new();
    if witness_binary.len() % 36 != 0 {
        return false; // Invalid binary format
    }
    let witness_count = witness_binary.len() / 36;
    
    for chunk in witness_binary.chunks_exact(36) {
        // Read u32 index (big-endian)
        let index = u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        
        // Read 32-byte field element
        let mut field_bytes = [0u8; 32];
        field_bytes.copy_from_slice(&chunk[4..36]);
        let field = FieldElement::from_be_bytes_reduce(&field_bytes);
        
        witness_map.insert(Witness(index), field);
    }
    let binary_parse_ms = t3.elapsed().as_millis();

    // 4. Decode using noirc_abi
    let t4 = Instant::now();
    let (inputs, return_value) = match abi.decode(&witness_map) {
        Ok(d) => d,
        Err(_) => return false,
    };
    let abi_decode_ms = t4.elapsed().as_millis();

    // 5. Convert to JsonTypes
    let t5 = Instant::now();
    let abi_types = abi.to_btree_map();
    let inputs_map: BTreeMap<String, JsonTypes> = match try_btree_map(inputs, |(key, value)| {
        JsonTypes::try_from_input_value(&value, &abi_types[&key])
            .map(|v| (key.clone(), v))
            .map_err(|e| format!("Failed to convert {}: {:?}", key, e))
    }) {
        Ok(m) => m,
        Err(_) => return false,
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
    let json_convert_ms = t5.elapsed().as_millis();

    #[derive(Serialize)]
    struct InputsAndReturn {
        inputs: BTreeMap<String, JsonTypes>,
        return_value: Option<JsonTypes>,
    }

    let result = InputsAndReturn { inputs: inputs_map, return_value: return_value_json };

    // 6. Serialize to MessagePack (use struct as map for JS compatibility)
    let t6 = Instant::now();
    let msgpack_result = match rmp_serde::to_vec_named(&result) {
        Ok(bytes) => bytes,
        Err(_) => return false,
    };
    let msgpack_serialize_ms = t6.elapsed().as_millis();

    let total_ms = total_start.elapsed().as_millis();

    // Log performance breakdown
    eprintln!("[noirc_abi_decode_jsi] PERF: witnesses={} total={}ms | abi_deser={}ms witness_deser={}ms binary_parse={}ms abi_decode={}ms json_convert={}ms msgpack_ser={}ms",
        witness_count, total_ms, abi_deserialize_ms, witness_deserialize_ms, binary_parse_ms, abi_decode_ms, json_convert_ms, msgpack_serialize_ms);

    // Return MessagePack bytes
    let mut result_vec = msgpack_result;
    result_vec.shrink_to_fit();
    let result_len = result_vec.len();
    let result_ptr = result_vec.as_mut_ptr();
    std::mem::forget(result_vec);

    unsafe {
        *result_out = result_ptr;
        *result_len_out = result_len;
    }

    true
}

/// JSI: Free memory allocated by Rust
#[no_mangle]
pub extern "C" fn noirc_abi_free_buffer(ptr: *mut c_uchar, len: usize) {
    if !ptr.is_null() && len > 0 {
        unsafe {
            let _ = Vec::from_raw_parts(ptr, len, len);
        }
    }
}
