//! Witness processing module for optimized native conversion
//!
//! Converts raw execution steps (from JavaScript via MessagePack) into
//! properly formatted ACIR witness data for barretenberg's chonk prover.
//!
//! Key optimizations vs JS:
//! - Native gzip decompression (10-30x faster)
//! - Binary witness format (no hex parsing)
//! - Direct bincode serialization (skips gzip roundtrip)
//! - Takes ownership of buffers (zero clones)

use flate2::read::GzDecoder;
use std::io::Read;
use serde::{Deserialize, Serialize};

use acir::native_types::{Witness, WitnessMap, WitnessStack};
use acir::AcirField;
use acir::FieldElement;

const FORMAT_MSGPACK_COMPACT: u8 = 3;

/// Serialize a WitnessStack as MsgpackCompact (format byte 3 + msgpack tuple-structs),
/// matching what `WitnessStack::serialize()` produces *before* gzip compression.
/// This avoids the Compression::best() → immediate decompress roundtrip.
pub fn serialize_witness_stack(
    stack: &WitnessStack<FieldElement>,
) -> Result<Vec<u8>, String> {
    let mut msgpack_buf = Vec::new();
    let mut serializer = rmp_serde::Serializer::new(&mut msgpack_buf)
        .with_bytes(rmp_serde::config::BytesMode::ForceIterables)
        .with_struct_tuple();
    serde::Serialize::serialize(stack, &mut serializer)
        .map_err(|e| format!("msgpack serialize: {}", e))?;

    let mut result = Vec::with_capacity(1 + msgpack_buf.len());
    result.push(FORMAT_MSGPACK_COMPACT);
    result.append(&mut msgpack_buf);
    Ok(result)
}

// ============================================================================
// Data Structures for IPC
// ============================================================================

/// Raw execution step from JavaScript
/// 
/// This structure is sent from JS via MessagePack:
/// - bytecode: kept gzipped (as received from simulation)
/// - witness: binary format (4 bytes index + 32 bytes field per entry)
///   This avoids slow MessagePack string encoding in JS while keeping Rust processing fast
/// - vk: verification key bytes (unchanged)
#[derive(Debug, Deserialize)]
pub struct RawExecutionStep {
    #[serde(rename = "functionName")]
    pub function_name: String,
    
    #[serde(rename = "bytecodeGzipped", with = "serde_bytes")]
    pub bytecode_gzipped: Vec<u8>,
    
    #[serde(rename = "witnessMapBinary", with = "serde_bytes")]
    pub witness_map_binary: Vec<u8>,
    
    #[serde(with = "serde_bytes")]
    pub vk: Vec<u8>,
}

/// Processed execution step ready for the chonk prover
/// 
/// After processing:
/// - bytecode: decompressed (barretenberg expects raw bytecode)
/// - witness: serialized as ACIR WitnessStack (uncompressed)
/// - vk: unchanged
/// 
/// NOTE: We use `to_vec_named()` to serialize as MessagePack maps with field names,
/// matching the format that C++ expects and that JavaScript V1 produces.
/// Field order doesn't matter for maps (unlike tuple serialization).
#[derive(Debug, Serialize)]
pub struct ProcessedExecutionStep {
    #[serde(rename = "functionName")]
    pub function_name: String,
    
    #[serde(with = "serde_bytes")]
    pub bytecode: Vec<u8>,
    
    #[serde(with = "serde_bytes")]
    pub witness: Vec<u8>,
    
    #[serde(with = "serde_bytes")]
    pub vk: Vec<u8>,
}

// ============================================================================
// Utility Functions
// ============================================================================

/// Decompress data if it starts with the gzip magic bytes (0x1f, 0x8b),
/// otherwise return a copy as-is.
pub fn decompress_if_gzipped(data: &[u8]) -> Result<Vec<u8>, String> {
    if data.len() >= 2 && data[0] == 0x1f && data[1] == 0x8b {
        let mut decoder = GzDecoder::new(data);
        let mut buf = Vec::new();
        decoder.read_to_end(&mut buf)
            .map_err(|e| format!("gzip decompress: {}", e))?;
        Ok(buf)
    } else {
        Ok(data.to_vec())
    }
}

// ============================================================================
// Processing Functions
// ============================================================================

/// Process a single raw execution step, consuming it to avoid cloning large buffers.
///
/// 1. Decompress bytecode (native gzip)
/// 2. Parse binary witness data into WitnessMap
/// 3. Serialize via bincode directly (no gzip roundtrip)
pub fn process_raw_step(raw: RawExecutionStep) -> Result<ProcessedExecutionStep, String> {
    // 1. Decompress bytecode — pre-allocate from gzip trailer (last 4 bytes = original size mod 2^32)
    let bytecode = {
        let gz = &raw.bytecode_gzipped;
        let capacity = if gz.len() >= 4 {
            let tail = &gz[gz.len() - 4..];
            u32::from_le_bytes([tail[0], tail[1], tail[2], tail[3]]) as usize
        } else {
            0
        };
        let mut decoder = GzDecoder::new(&gz[..]);
        let mut buf = Vec::with_capacity(capacity);
        decoder.read_to_end(&mut buf)
            .map_err(|e| format!("Failed to decompress bytecode for {}: {}", raw.function_name, e))?;
        buf
    };

    // 2. Parse witnesses from binary format: 4-byte BE u32 index + 32-byte BE field element
    let witness_map = {
        let data = &raw.witness_map_binary;
        let mut map = WitnessMap::new();
        let mut offset = 0;
        while offset + 36 <= data.len() {
            let index = u32::from_be_bytes([
                data[offset], data[offset + 1], data[offset + 2], data[offset + 3],
            ]);
            offset += 4;
            let mut field_bytes = [0u8; 32];
            field_bytes.copy_from_slice(&data[offset..offset + 32]);
            offset += 32;
            map.insert(Witness(index), FieldElement::from_be_bytes_reduce(&field_bytes));
        }
        map
    };

    // 3. Serialize WitnessStack as MsgpackCompact with format byte prefix.
    //    This replicates what WitnessStack::serialize() does internally, but skips
    //    the Compression::best() gzip that we'd immediately decompress anyway.
    let witness_stack: WitnessStack<FieldElement> = witness_map.into();
    let witness = serialize_witness_stack(&witness_stack)
        .map_err(|e| format!("Failed to serialize WitnessStack for {}: {}", raw.function_name, e))?;

    Ok(ProcessedExecutionStep {
        bytecode,
        witness,
        vk: raw.vk,
        function_name: raw.function_name,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_field_element_with_prefix() {
        let hex = "0x0000000000000000000000000000000000000000000000000000000000000001";
        let result = FieldElement::from_hex(hex);
        assert!(result.is_some());
    }

    #[test]
    fn test_parse_field_element_without_prefix() {
        let hex = "1";
        let result = FieldElement::from_hex(hex);
        assert!(result.is_some());
    }

    #[test]
    fn test_serialize_uncompressed_matches_acir_roundtrip() {
        let mut witness_map = WitnessMap::new();
        witness_map.insert(Witness(0), FieldElement::from_hex("0x1").unwrap());
        witness_map.insert(Witness(1), FieldElement::from_hex("0x2").unwrap());

        let witness_stack: WitnessStack<FieldElement> = witness_map.into();

        // Our fast path (msgpack compact, no gzip)
        let direct = serialize_witness_stack(&witness_stack).unwrap();

        // Via WitnessStack::serialize() then gunzip (canonical path)
        let gzipped = witness_stack.serialize().unwrap();
        let mut decoder = GzDecoder::new(&gzipped[..]);
        let mut roundtrip = Vec::new();
        decoder.read_to_end(&mut roundtrip).unwrap();

        assert_eq!(direct, roundtrip, "uncompressed fast path must match gzip-roundtrip output");
    }
}

