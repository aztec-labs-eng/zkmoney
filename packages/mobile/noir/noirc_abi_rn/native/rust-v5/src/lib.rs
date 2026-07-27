#![allow(clippy::not_unsafe_ptr_arg_deref)]

use std::collections::BTreeMap;
use std::os::raw::c_uchar;
use std::cell::RefCell;

use acir::native_types::{Witness, WitnessMap, WitnessStack};
use acir::circuit::ErrorSelector;
use acir::AcirField;
use acvm::FieldElement;
use noirc_abi::{Abi, AbiErrorType, decode_value, display_abi_error, input_parser::{InputValue, json::JsonTypes}};
use serde::{Serialize, Deserialize};
use iter_extended::try_btree_map;

// ============================================================================
// Thread-local error storage for debugging
// ============================================================================

thread_local! {
    static LAST_ERROR: RefCell<String> = RefCell::new(String::new());
}

fn set_last_error(msg: &str) {
    LAST_ERROR.with(|e| {
        *e.borrow_mut() = msg.to_string();
    });
    // Also print to stderr for immediate visibility in logs
    eprintln!("[noirc_abi_rn] ERROR: {}", msg);
}

fn clear_last_error() {
    LAST_ERROR.with(|e| {
        e.borrow_mut().clear();
    });
}

/// Get the last error message (for debugging)
#[no_mangle]
pub extern "C" fn noirc_abi_get_last_error(
    result_out: *mut *mut c_uchar,
    result_len_out: *mut usize,
) -> bool {
    if result_out.is_null() || result_len_out.is_null() {
        return false;
    }

    LAST_ERROR.with(|e| {
        let error = e.borrow();
        if error.is_empty() {
            unsafe {
                *result_out = std::ptr::null_mut();
                *result_len_out = 0;
            }
            return true;
        }

        let mut error_bytes = error.as_bytes().to_vec();
        error_bytes.shrink_to_fit();
        let len = error_bytes.len();
        let ptr = error_bytes.as_mut_ptr();
        std::mem::forget(error_bytes);

        unsafe {
            *result_out = ptr;
            *result_len_out = len;
        }
        true
    })
}

// ============================================================================
// JSI-Compatible FFI Functions (MessagePack-based)
// ============================================================================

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
    clear_last_error();
    
    if witness_msgpack.is_null() || result_out.is_null() || result_len_out.is_null() {
        set_last_error("serialize_witness: null pointer argument");
        return false;
    }

    // Read MessagePack data
    let msgpack_slice = unsafe { std::slice::from_raw_parts(witness_msgpack, witness_len) };
    
    // Deserialize from MessagePack
    let pairs: Vec<(u32, String)> = match rmp_serde::from_slice(msgpack_slice) {
        Ok(p) => p,
        Err(e) => {
            set_last_error(&format!("serialize_witness: msgpack decode failed: {:?}", e));
            return false;
        }
    };

    // Build witness map
    let mut witness_map = WitnessMap::new();
    for (index, hex_value) in pairs {
        let value = match FieldElement::from_hex(&hex_value) {
            Some(v) => v,
            None => {
                set_last_error(&format!("serialize_witness: invalid hex at index {}: {}", index, hex_value));
                return false;
            }
        };
        witness_map.insert(Witness(index), value);
    }

    // Convert to WitnessStack and serialize to binary
    let witness_stack: WitnessStack<FieldElement> = witness_map.into();
    let serialized = match witness_stack.serialize() {
        Ok(bytes) => bytes,
        Err(e) => {
            set_last_error(&format!("serialize_witness: serialization failed: {:?}", e));
            return false;
        }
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
    clear_last_error();
    
    if abi_msgpack.is_null() || inputs_msgpack.is_null() || result_out.is_null() || result_len_out.is_null() {
        set_last_error("abi_encode: null pointer argument");
        return false;
    }

    // Read MessagePack data
    let abi_slice = unsafe { std::slice::from_raw_parts(abi_msgpack, abi_len) };
    let inputs_slice = unsafe { std::slice::from_raw_parts(inputs_msgpack, inputs_len) };
    
    // Log sizes for debugging
    // eprintln!("[noirc_abi_rn] abi_encode: abi_len={}, inputs_len={}", abi_len, inputs_len);
    
    // 1. Deserialize ABI from MessagePack
    let abi: Abi = match rmp_serde::from_slice(abi_slice) {
        Ok(a) => a,
        Err(e) => {
            set_last_error(&format!("abi_encode: ABI msgpack decode failed (len={}): {:?}", abi_len, e));
            return false;
        }
    };
    
    // Log ABI parameter names
    let param_names: Vec<_> = abi.parameters.iter().map(|p| p.name.as_str()).collect();
    // eprintln!("[noirc_abi_rn] abi_encode: ABI params={:?}", param_names);

    // 2. Deserialize inputs from MessagePack (handles binary blobs!)
    let inputs_raw: rmpv::Value = match rmpv::decode::read_value(&mut &inputs_slice[..]) {
        Ok(v) => v,
        Err(e) => {
            set_last_error(&format!("abi_encode: inputs msgpack decode failed (len={}): {:?}", inputs_len, e));
            return false;
        }
    };
    
    // Convert MessagePack value to serde_json::Value (handles binary → hex conversion)
    let json_value = match msgpack_value_to_json_value(inputs_raw) {
        Ok(jv) => jv,
        Err(e) => {
            set_last_error(&format!("abi_encode: msgpack→json conversion failed: {}", e));
            return false;
        }
    };
    
    // Log input keys for debugging
    if let serde_json::Value::Object(ref map) = json_value {
        let input_keys: Vec<_> = map.keys().collect();
        // eprintln!("[noirc_abi_rn] abi_encode: input keys={:?}", input_keys);
    }
    
    // Convert serde_json::Value to JsonTypes (via serde)
    let inputs: BTreeMap<String, JsonTypes> = match serde_json::from_value(json_value.clone()) {
        Ok(i) => i,
        Err(e) => {
            set_last_error(&format!("abi_encode: json→JsonTypes conversion failed: {:?}, json={}", e, json_value));
            return false;
        }
    };

    // 3. Convert JsonTypes to InputValue using the ABI
    let abi_map = abi.to_btree_map();
    let parsed_inputs: BTreeMap<String, InputValue> = match try_btree_map(abi_map, |(arg_name, abi_type)| {
        let value = inputs.get(&arg_name)
            .ok_or_else(|| format!("Missing argument: {} (available: {:?})", arg_name, inputs.keys().collect::<Vec<_>>()))?;
        InputValue::try_from_json(value.clone(), &abi_type, &arg_name)
            .map(|input_value| (arg_name.clone(), input_value))
            .map_err(|e| format!("Failed to parse '{}': {:?}", arg_name, e))
    }) {
        Ok(p) => p,
        Err(e) => {
            set_last_error(&format!("abi_encode: InputValue conversion failed: {}", e));
            return false;
        }
    };

    // 4. Encode to witness map
    let witness_map = match abi.encode(&parsed_inputs, None) {
        Ok(w) => w,
        Err(e) => {
            set_last_error(&format!("abi_encode: witness encoding failed: {:?}", e));
            return false;
        }
    };
    
    // 5. Convert WitnessMap to binary format (FAST! - same as abiDecodeJSI input)
    // Format: [u32 index (big-endian), 32-byte field element]*
    let mut witness_binary = Vec::new();
    for (witness, field) in witness_map.into_iter() {
        // Write u32 index (big-endian)
        witness_binary.extend_from_slice(&witness.witness_index().to_be_bytes());
        // Write 32-byte field element (big-endian)
        witness_binary.extend_from_slice(&field.to_be_bytes());
    }

    // 6. Wrap binary in MessagePack (FAST! - no string encoding)
    let msgpack_result = match rmp_serde::to_vec(&witness_binary) {
        Ok(bytes) => bytes,
        Err(e) => {
            set_last_error(&format!("abi_encode: result msgpack encode failed: {:?}", e));
            return false;
        }
    };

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
    clear_last_error();
    
    if abi_msgpack.is_null() || witness_msgpack.is_null() || result_out.is_null() || result_len_out.is_null() {
        set_last_error("abi_decode: null pointer argument");
        return false;
    }

    // Read MessagePack data
    let abi_slice = unsafe { std::slice::from_raw_parts(abi_msgpack, abi_len) };
    let witness_slice = unsafe { std::slice::from_raw_parts(witness_msgpack, witness_len) };
    
    // 1. Deserialize from MessagePack
    let abi: Abi = match rmp_serde::from_slice(abi_slice) {
        Ok(a) => a,
        Err(e) => {
            set_last_error(&format!("abi_decode: ABI msgpack decode failed: {:?}", e));
            return false;
        }
    };

    // 2. Deserialize binary witness data (MessagePack wraps a Uint8Array)
    let witness_binary: Vec<u8> = match rmp_serde::from_slice(witness_slice) {
        Ok(w) => w,
        Err(e) => {
            set_last_error(&format!("abi_decode: witness msgpack decode failed: {:?}", e));
            return false;
        }
    };

    // 3. Parse binary format: [u32 index (big-endian), [u8; 32] field]*
    let mut witness_map = WitnessMap::new();
    if witness_binary.len() % 36 != 0 {
        set_last_error(&format!("abi_decode: invalid witness binary length {} (not multiple of 36)", witness_binary.len()));
        return false;
    }
    
    for chunk in witness_binary.chunks_exact(36) {
        // Read u32 index (big-endian)
        let index = u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        
        // Read 32-byte field element
        let mut field_bytes = [0u8; 32];
        field_bytes.copy_from_slice(&chunk[4..36]);
        let field = FieldElement::from_be_bytes_reduce(&field_bytes);
        
        witness_map.insert(Witness(index), field);
    }

    // 4. Decode using noirc_abi
    let (inputs, return_value) = match abi.decode(&witness_map) {
        Ok(d) => d,
        Err(e) => {
            set_last_error(&format!("abi_decode: witness decode failed: {:?}", e));
            return false;
        }
    };

    // 5. Convert to JsonTypes
    let abi_types = abi.to_btree_map();
    let inputs_map: BTreeMap<String, JsonTypes> = match try_btree_map(inputs, |(key, value)| {
        JsonTypes::try_from_input_value(&value, &abi_types[&key])
            .map(|v| (key.clone(), v))
            .map_err(|e| format!("Failed to convert {}: {:?}", key, e))
    }) {
        Ok(m) => m,
        Err(e) => {
            set_last_error(&format!("abi_decode: JsonTypes conversion failed: {}", e));
            return false;
        }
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

    // 6. Serialize to MessagePack (use struct as map for JS compatibility)
    let msgpack_result = match rmp_serde::to_vec_named(&result) {
        Ok(bytes) => bytes,
        Err(e) => {
            set_last_error(&format!("abi_decode: result msgpack encode failed: {:?}", e));
            return false;
        }
    };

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

// ============================================================================
// Synchronous Error Decoding (for abiDecodeError JSI)
// ============================================================================

/// Input structure for error decoding (deserialized from JSON)
#[derive(Deserialize)]
struct DecodeErrorInput {
    error_types: BTreeMap<ErrorSelector, AbiErrorType>,
    selector: String,
    data: Vec<String>,
}

/// Result that can be either a string or a JSON object
#[derive(Serialize)]
#[serde(untagged)]
enum DecodeErrorResult {
    String(String),
    Object(serde_json::Value),
}

/// JSI: Decode an assertion error payload (SYNCHRONOUS - runs on JS thread)
/// Input: JSON string with { error_types, selector, data }
/// Output: JSON string (either a plain string or a JSON object)
///
/// This is synchronous because:
/// 1. Error payloads are tiny (a few field elements)
/// 2. The decode is pure CPU (no I/O, no proving)
/// 3. Callers (resolveAssertionMessage, enrichNoirError) are sync in upstream
#[no_mangle]
pub extern "C" fn noirc_abi_decode_error_jsi(
    input_json: *const c_uchar,
    input_len: usize,
    result_out: *mut *mut c_uchar,
    result_len_out: *mut usize,
) -> bool {
    clear_last_error();

    if input_json.is_null() || result_out.is_null() || result_len_out.is_null() {
        set_last_error("decode_error: null pointer argument");
        return false;
    }

    let json_slice = unsafe { std::slice::from_raw_parts(input_json, input_len) };

    let input: DecodeErrorInput = match serde_json::from_slice(json_slice) {
        Ok(i) => i,
        Err(e) => {
            set_last_error(&format!("decode_error: JSON parse failed: {:?}", e));
            return false;
        }
    };

    // Parse selector as u64 → ErrorSelector
    let selector_u64: u64 = match input.selector.parse() {
        Ok(v) => v,
        Err(e) => {
            set_last_error(&format!("decode_error: invalid selector '{}': {:?}", input.selector, e));
            return false;
        }
    };
    let selector = ErrorSelector::new(selector_u64);

    // Parse data strings as FieldElements (hex format: "0x..." or bare hex)
    let mut data: Vec<FieldElement> = Vec::with_capacity(input.data.len());
    for (i, hex_str) in input.data.iter().enumerate() {
        match FieldElement::from_hex(hex_str) {
            Some(fe) => data.push(fe),
            None => {
                set_last_error(&format!("decode_error: invalid field element at index {}: '{}'", i, hex_str));
                return false;
            }
        }
    }

    // Look up the error type by selector
    let error_type = match input.error_types.get(&selector) {
        Some(et) => et.clone(),
        None => {
            set_last_error(&format!("decode_error: missing error type for selector {}", selector_u64));
            return false;
        }
    };

    // Decode based on error type (mirrors upstream WASM logic)
    let result = match error_type {
        AbiErrorType::String { string } => {
            DecodeErrorResult::String(string)
        }
        error_type @ AbiErrorType::FmtString { .. } => {
            let display = display_abi_error(&data, error_type);
            DecodeErrorResult::String(display.to_string())
        }
        AbiErrorType::Custom(typ) => {
            // Upstream added a `name: &str` param to `decode_value` at noir 842974fc for
            // more descriptive MissingParam errors. Passing "error" since this is a custom
            // error payload decode.
            match decode_value(&mut data.into_iter(), &typ, "error") {
                Ok(input_value) => {
                    match JsonTypes::try_from_input_value(&input_value, &typ) {
                        Ok(json_types) => {
                            match serde_json::to_value(&json_types) {
                                Ok(v) => DecodeErrorResult::Object(v),
                                Err(e) => {
                                    set_last_error(&format!("decode_error: json serialization failed: {:?}", e));
                                    return false;
                                }
                            }
                        }
                        Err(e) => {
                            set_last_error(&format!("decode_error: JsonTypes conversion failed: {:?}", e));
                            return false;
                        }
                    }
                }
                Err(e) => {
                    set_last_error(&format!("decode_error: decode_value failed: {:?}", e));
                    return false;
                }
            }
        }
    };

    // Serialize result to JSON
    let result_json = match serde_json::to_vec(&result) {
        Ok(bytes) => bytes,
        Err(e) => {
            set_last_error(&format!("decode_error: result serialization failed: {:?}", e));
            return false;
        }
    };

    let mut result_vec = result_json;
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

// ============================================================================
// Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    /// Helper: call the FFI function with a JSON string, return the parsed result
    fn decode_error(json_input: &str) -> Result<serde_json::Value, String> {
        let mut result_out: *mut c_uchar = std::ptr::null_mut();
        let mut result_len: usize = 0;

        let success = noirc_abi_decode_error_jsi(
            json_input.as_ptr(),
            json_input.len(),
            &mut result_out,
            &mut result_len,
        );

        if !success {
            return Err(LAST_ERROR.with(|e| e.borrow().clone()));
        }

        let result_bytes = std::ptr::slice_from_raw_parts(result_out, result_len);
        let value: serde_json::Value = serde_json::from_slice(
            // SAFETY: result_out was just allocated by our FFI function
            unsafe { &*result_bytes },
        ).map_err(|e| format!("JSON parse failed: {:?}", e))?;

        // Free the buffer
        noirc_abi_free_buffer(result_out, result_len);

        Ok(value)
    }

    #[test]
    fn test_string_error() {
        // AbiErrorType::String { string: "Not enough balance" }
        // ErrorSelector serializes as string of u64
        let input = r#"{
            "error_types": {
                "100": { "error_kind": "string", "string": "Not enough balance" }
            },
            "selector": "100",
            "data": []
        }"#;

        let result = decode_error(input).expect("decode should succeed");
        assert_eq!(result, serde_json::Value::String("Not enough balance".into()));
    }

    #[test]
    fn test_fmtstring_error() {
        // AbiErrorType::FmtString with a simple format string and one integer item
        // Format: "Balance is {}" with one field element item
        // The FmtString stores: the string as field elements, then length of items, then items
        //
        // For a simple case: error message "hello" with no interpolated items
        let input = r#"{
            "error_types": {
                "200": {
                    "error_kind": "fmtstring",
                    "length": 5,
                    "item_types": []
                }
            },
            "selector": "200",
            "data": [
                "0x0000000000000000000000000000000000000000000000000000000000000068",
                "0x0000000000000000000000000000000000000000000000000000000000000065",
                "0x000000000000000000000000000000000000000000000000000000000000006c",
                "0x000000000000000000000000000000000000000000000000000000000000006c",
                "0x000000000000000000000000000000000000000000000000000000000000006f",
                "0x0000000000000000000000000000000000000000000000000000000000000000"
            ]
        }"#;
        // "hello" = [0x68, 0x65, 0x6c, 0x6c, 0x6f] as field elements, then 0 for item count

        let result = decode_error(input).expect("decode should succeed");
        assert_eq!(result, serde_json::Value::String("hello".into()));
    }

    #[test]
    fn test_custom_error_field() {
        // AbiErrorType::Custom(AbiType::Field)
        // With #[serde(tag = "error_kind")] + #[serde(tag = "kind")],
        // both tags flatten into one object
        let input = r#"{
            "error_types": {
                "300": {
                    "error_kind": "custom",
                    "kind": "field"
                }
            },
            "selector": "300",
            "data": [
                "0x000000000000000000000000000000000000000000000000000000000000002a"
            ]
        }"#;
        // Field element 0x2a = 42

        let result = decode_error(input).expect("decode should succeed");
        // Custom errors return a JSON value (the decoded field as hex string)
        assert!(result.is_string(), "Custom field should return a hex string, got: {:?}", result);
    }

    #[test]
    fn test_missing_selector() {
        let input = r#"{
            "error_types": {
                "100": { "error_kind": "string", "string": "hello" }
            },
            "selector": "999",
            "data": []
        }"#;

        let result = decode_error(input);
        assert!(result.is_err(), "Should fail for missing selector");
        assert!(result.unwrap_err().contains("missing error type"));
    }

    #[test]
    fn test_invalid_field_element() {
        let input = r#"{
            "error_types": {
                "100": {
                    "error_kind": "custom",
                    "kind": "field"
                }
            },
            "selector": "100",
            "data": ["not_a_hex_value"]
        }"#;

        let result = decode_error(input);
        assert!(result.is_err(), "Should fail for invalid field element");
        assert!(result.unwrap_err().contains("invalid field element"));
    }
}
