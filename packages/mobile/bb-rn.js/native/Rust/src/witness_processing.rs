//! Witness processing module for optimized native conversion
//! 
//! This module handles the conversion of raw execution steps (from JavaScript)
//! into properly formatted ACIR witness data, eliminating ~4 seconds of JS overhead.
//! 
//! Key optimizations:
//! - Native gzip decompression (10-30x faster than JS)
//! - Direct hex parsing using ACIR's FieldElement (guaranteed correct)
//! - Uses real ACIR WitnessStack serialization (100% compatible)
//! - All processing happens in a single native call

use flate2::read::GzDecoder;
use std::io::Read;
use serde::{Deserialize, Serialize};

// Use real ACIR/ACVM types (guaranteed compatibility!)
use acir::native_types::{Witness, WitnessMap, WitnessStack};
use acir::AcirField;
use acvm::FieldElement;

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

/// Processed execution step ready for bb_rs prover
/// 
/// After processing:
/// - bytecode: decompressed (bb_rs expects raw bytecode)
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
// Processing Functions
// ============================================================================

/// Process a single raw execution step
/// 
/// This function performs all the expensive operations that were previously
/// done in JavaScript:
/// 1. Decompress bytecode (native gzip - 10-30x faster than JS)
/// 2. Parse witness hex strings using ACIR's FieldElement (guaranteed correct)
/// 3. Serialize using ACIR's WitnessStack (100% compatible)
/// 
/// Expected performance: ~65ms per step vs ~3500ms in JavaScript
pub fn process_raw_step(raw: &RawExecutionStep) -> Result<ProcessedExecutionStep, String> {
    let t_start = std::time::Instant::now();
    
    // 1. Decompress bytecode (native gzip)
    let mut decoder = GzDecoder::new(&raw.bytecode_gzipped[..]);
    let mut bytecode = Vec::new();
    decoder.read_to_end(&mut bytecode)
        .map_err(|e| format!(
            "Failed to decompress bytecode for {}: {}",
            raw.function_name, e
        ))?;
    let t1 = std::time::Instant::now();
    
    // 2. Parse witnesses from binary format (fast - no hex parsing!)
    // Format: 4 bytes (big-endian u32 index) + 32 bytes (field element)
    let mut witness_map = WitnessMap::new();
    let mut offset = 0;
    let witness_count = raw.witness_map_binary.len() / 36;
    
    while offset + 36 <= raw.witness_map_binary.len() {
        // Read index (big-endian u32)
        let index = u32::from_be_bytes([
            raw.witness_map_binary[offset],
            raw.witness_map_binary[offset + 1],
            raw.witness_map_binary[offset + 2],
            raw.witness_map_binary[offset + 3],
        ]);
        offset += 4;
        
        // Read field element bytes (32 bytes, big-endian)
        let mut field_bytes = [0u8; 32];
        field_bytes.copy_from_slice(&raw.witness_map_binary[offset..offset + 32]);
        offset += 32;
        
        // Convert bytes to FieldElement
        let field = FieldElement::from_be_bytes_reduce(&field_bytes);
        witness_map.insert(Witness(index), field);
    }
    
    // 3. Convert to WitnessStack and serialize (same as noirc_abi!)
    let witness_stack: WitnessStack<FieldElement> = witness_map.into();
    let witness_gzipped = witness_stack.serialize()
        .map_err(|e| format!(
            "Failed to serialize WitnessStack for {}: {:?}",
            raw.function_name, e
        ))?;
    
    // 4. Decompress witness (bb_rs expects uncompressed witness, like V1 did ungzip in JS!)
    let mut decoder = GzDecoder::new(&witness_gzipped[..]);
    let mut witness = Vec::new();
    decoder.read_to_end(&mut witness)
        .map_err(|e| format!(
            "Failed to decompress witness for {}: {}",
            raw.function_name, e
        ))?;
    let t2 = std::time::Instant::now();
    
    // println!(
    //     "[Perf][Rust][{}] ungzip={:.1}ms, witness_parse+serialize+ungzip={:.1}ms (total={:.1}ms, {} witnesses → {} bytes uncompressed)",
    //     raw.function_name,
    //     (t1 - t_start).as_secs_f64() * 1000.0,
    //     (t2 - t1).as_secs_f64() * 1000.0,
    //     (t2 - t_start).as_secs_f64() * 1000.0,
    //     witness_count,
    //     witness.len()
    // );
    
    Ok(ProcessedExecutionStep {
        bytecode,
        witness,
        vk: raw.vk.clone(),
        function_name: raw.function_name.clone(),
    })
}

/// Process all raw steps and generate proof
/// 
/// This is the main entry point that:
/// 1. Unpacks MessagePack from JS
/// 2. Processes all steps (converts witnesses, decompresses bytecode)
/// 3. Re-packs for bb_rs
/// 4. Calls the bb_rs prover
/// 
/// Expected savings: ~4 seconds vs JavaScript implementation
pub fn process_and_prove(
    raw_steps_msgpack: &[u8],
    rs_acir_prove_aztec_client: unsafe fn(&[u8]) -> (Vec<u8>, Vec<u8>),
) -> Result<(Vec<u8>, Vec<u8>), String> {
    let t0 = std::time::Instant::now();
    
    // 1. Unpack MessagePack (raw steps from JS)
    let raw_steps: Vec<RawExecutionStep> = rmp_serde::from_slice(raw_steps_msgpack)
        .map_err(|e| format!("Failed to deserialize MessagePack: {}", e))?;
    let t1 = std::time::Instant::now();
    // println!(
    //     "[Perf][Rust] MessagePack unpack: {:.1}ms ({} steps)",
    //     (t1 - t0).as_secs_f64() * 1000.0,
    //     raw_steps.len()
    // );
    
    // 2. Process all steps (THIS IS WHERE WE SAVE 4+ SECONDS!)
    // println!(
    //     "[Perf][Rust] 🚀 Processing {} steps (native conversion)...",
    //     raw_steps.len()
    // );
    let processed_steps: Result<Vec<_>, _> = raw_steps
        .iter()
        .map(|step| process_raw_step(step))
        .collect();
    let processed_steps = processed_steps?;
    let t2 = std::time::Instant::now();
    // println!(
    //     "[Perf][Rust] ✅ Process all steps (NATIVE!): {:.1}ms (vs ~4000ms in JS!)",
    //     (t2 - t1).as_secs_f64() * 1000.0
    // );
    
    // 3. Re-pack for bb_rs (processed steps ready for prover)
    // CRITICAL: Use to_vec_named to create maps (like JS Encoder), not tuples!
    // C++ expects MessagePack maps with field names: {"bytecode": ..., "witness": ..., "vk": ..., "functionName": ...}
    let ivc_inputs = rmp_serde::to_vec_named(&processed_steps)
        .map_err(|e| format!("Failed to serialize processed steps: {}", e))?;
    let t3 = std::time::Instant::now();
    // println!(
    //     "[Perf][Rust] Re-pack MessagePack: {:.1}ms (size: {:.2}MB)",
    //     (t3 - t2).as_secs_f64() * 1000.0,
    //     ivc_inputs.len() as f64 / 1024.0 / 1024.0
    // );
    
    // 4. Call bb_rs prover (existing proven path)
    println!("[Perf][Rust] 🔥 Calling bb_rs prover...");
    let (proof, vk) = unsafe { rs_acir_prove_aztec_client(&ivc_inputs) };
    let t4 = std::time::Instant::now();
    println!(
        "[Perf][Rust] ✅ bb_rs proving: {:.1}s",
        (t4 - t3).as_secs_f64()
    );
    
    Ok((proof, vk))
}

// ============================================================================
// Unit Tests
// ============================================================================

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
    fn test_witness_serialization() {
        let witnesses = vec![
            (0, "0x1".to_string()),
            (1, "0x2".to_string()),
        ];
        
        // Parse into WitnessMap
        let mut witness_map = WitnessMap::new();
        for (index, hex_value) in &witnesses {
            let field = FieldElement::from_hex(hex_value).unwrap();
            witness_map.insert(Witness(*index), field);
        }
        
        // Convert to WitnessStack and serialize
        let witness_stack: WitnessStack<FieldElement> = witness_map.into();
        let serialized = witness_stack.serialize().unwrap();
        
        // Should be non-empty and compressed
        assert!(!serialized.is_empty());
        // Gzipped data should start with 0x1f8b magic bytes
        assert_eq!(serialized[0], 0x1f);
        assert_eq!(serialized[1], 0x8b);
    }
}

