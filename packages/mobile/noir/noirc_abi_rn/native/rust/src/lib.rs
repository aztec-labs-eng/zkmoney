#![allow(clippy::not_unsafe_ptr_arg_deref)]

use std::collections::BTreeMap;
use std::os::raw::c_uchar;

use acir::native_types::{Witness, WitnessMap, WitnessStack};
use acir::AcirField;
use acvm::FieldElement;
use noirc_abi::{Abi, input_parser::{InputValue, json::JsonTypes}};
use serde::Serialize;
use iter_extended::try_btree_map;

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
    if abi_msgpack.is_null() || inputs_msgpack.is_null() || result_out.is_null() || result_len_out.is_null() {
        return false;
    }

    // Read MessagePack data
    let abi_slice = unsafe { std::slice::from_raw_parts(abi_msgpack, abi_len) };
    let inputs_slice = unsafe { std::slice::from_raw_parts(inputs_msgpack, inputs_len) };
    
    // 1. Deserialize ABI from MessagePack
    let abi: Abi = match rmp_serde::from_slice(abi_slice) {
        Ok(a) => a,
        Err(_) => return false,
    };

    // 2. Deserialize inputs from MessagePack (handles binary blobs!)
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

    // 3. Convert JsonTypes to InputValue using the ABI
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

    // 4. Encode to witness map
    let witness_map = match abi.encode(&parsed_inputs, None) {
        Ok(w) => w,
        Err(_) => return false,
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
        Err(_) => return false,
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
    if abi_msgpack.is_null() || witness_msgpack.is_null() || result_out.is_null() || result_len_out.is_null() {
        return false;
    }

    // Read MessagePack data
    let abi_slice = unsafe { std::slice::from_raw_parts(abi_msgpack, abi_len) };
    let witness_slice = unsafe { std::slice::from_raw_parts(witness_msgpack, witness_len) };
    
    // 1. Deserialize from MessagePack
    let abi: Abi = match rmp_serde::from_slice(abi_slice) {
        Ok(a) => a,
        Err(_) => return false,
    };

    // 2. Deserialize binary witness data (MessagePack wraps a Uint8Array)
    let witness_binary: Vec<u8> = match rmp_serde::from_slice(witness_slice) {
        Ok(w) => w,
        Err(_) => return false,
    };

    // 3. Parse binary format: [u32 index (big-endian), [u8; 32] field]*
    let mut witness_map = WitnessMap::new();
    if witness_binary.len() % 36 != 0 {
        return false; // Invalid binary format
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
        Err(_) => return false,
    };

    // 5. Convert to JsonTypes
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

    #[derive(Serialize)]
    struct InputsAndReturn {
        inputs: BTreeMap<String, JsonTypes>,
        return_value: Option<JsonTypes>,
    }

    let result = InputsAndReturn { inputs: inputs_map, return_value: return_value_json };

    // 6. Serialize to MessagePack (use struct as map for JS compatibility)
    let msgpack_result = match rmp_serde::to_vec_named(&result) {
        Ok(bytes) => bytes,
        Err(_) => return false,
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

/// JSI: Free memory allocated by Rust
#[no_mangle]
pub extern "C" fn noirc_abi_free_buffer(ptr: *mut c_uchar, len: usize) {
    if !ptr.is_null() && len > 0 {
        unsafe {
            let _ = Vec::from_raw_parts(ptr, len, len);
        }
    }
}
