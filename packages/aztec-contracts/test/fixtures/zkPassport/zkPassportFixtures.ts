import * as fs from 'fs'
import * as path from 'path'
import { proofToFields } from "@zkpassport/utils"

//public inputs
//proof_a: [0] - certificate_registry_root
//         [1] - comm_out

//proof_b: [0] - comm_in
//         [1] - comm_out

//proof_c: [0]-[7] - date
//         [8] - comm_in
//         [9] - comm_out

//issue is that proof_c and d do not match

//proof_d: [0] - comm_in
//         [n-1] - scoped_nullifier

//need to check to see if the inputs are jsut 2, or they are all of the public_inouts that are needed

/**
 * Helper function to parse base64-encoded verification key into an array of Field elements
 */
export function parseBase64VerificationKey(base64Str: string): bigint[] {
  try {
    console.log("Decoding base64-encoded verification key")
    
    // Decode the base64 string to a buffer
    const buffer = Buffer.from(base64Str, 'base64')
    console.log(`Decoded buffer length: ${buffer.length} bytes`)
    
    // Based on analysis of the vkey structure:
    // - The first 8 bytes contain metadata (possibly version and counts)
    // - Bytes 4-7 appear to indicate the number of field elements (as uint32)
    // - The actual field elements start at offset 16
    const view = new DataView(new Uint8Array(buffer).buffer)
    const indicatedFieldCount = view.getUint32(4, false) // Read as big-endian
    console.log(`Header indicates ${indicatedFieldCount} field elements`)
    
    // Start reading field elements from offset 16
    const startOffset = 16
    
    // Calculate how many complete field elements we can extract
    const availableBytes = buffer.length - startOffset
    const possibleElements = Math.floor(availableBytes / 32)
    console.log(`Can extract up to ${possibleElements} complete field elements from remaining ${availableBytes} bytes`)
    
    // BN254 field modulus
    const fieldModulus = BigInt('0x30644e72e131a029b85045b68181585d97816a916871ca8d3c208c16d87cfd47')
    
    // Extract field elements (32 bytes each)
    const result: bigint[] = []
    let offset = startOffset
    
    // Read field elements until we reach the end of the buffer
    while (offset + 32 <= buffer.length) {
      // Read 32 bytes as a big-endian value
      const bytes = buffer.slice(offset, offset + 32)
      const hex = '0x' + bytes.toString('hex')
      
      try {
        // Convert to BigInt and ensure it's within the field modulus
        let fieldElement = BigInt(hex)
        
        // Reduce modulo the field modulus to ensure it's a valid field element
        fieldElement = fieldElement % fieldModulus
        
        result.push(fieldElement)
      } catch (e) {
        console.warn(`Failed to convert bytes at offset ${offset} to BigInt: ${e}`)
        // Push a zero value to maintain the correct array length
        result.push(BigInt(0))
      }
      
      offset += 32
    }
    
    console.log(`Successfully extracted ${result.length} field elements`)
    
    // For compatibility with the contract that expects 128 elements
    // We'll pad or truncate, but log a warning if the number doesn't match expectations
    if (result.length !== indicatedFieldCount && indicatedFieldCount > 0) {
      console.warn(`Warning: Header indicated ${indicatedFieldCount} elements but extracted ${result.length}`)
    }
    
    if (result.length < 128) {
      console.warn(`Warning: Extracted only ${result.length} elements, padding to 128 for contract compatibility`)
      return [...result, ...Array(128 - result.length).fill(BigInt(0))]
    } else if (result.length > 128) {
      console.warn(`Warning: Extracted ${result.length} elements, truncating to 128 for contract compatibility`)
      return result.slice(0, 128)
    }
    
    return result
  } catch (error) {
    console.error("Error parsing base64 verification key:", error)
    // Return a fallback array of 128 zeros
    return Array(128).fill(BigInt(0))
  }
}

/**
 * Helper function to analyze the structure of a base64-encoded verification key
 */
export function analyzeBase64VerificationKey(base64Str: string): { 
  bufferLength: number, 
  headerBytes: Uint8Array,
  fieldElementCount: number,
  sampleElements: Array<{ offset: number, bytes: Buffer, asBigInt: bigint, isInRange: boolean }>
} {
  // Decode the base64 string to a buffer
  const buffer = Buffer.from(base64Str, 'base64')
  
  // Extract the header (first 16 bytes)
  const headerBytes = buffer.slice(0, 16)
  
  // Create a DataView to read structured data
  const view = new DataView(new Uint8Array(buffer).buffer)
  
  // Try to interpret the header
  // These interpretations are based on examining the structure
  const possibleCounts = [
    view.getUint32(0, false), // First 4 bytes as uint32
    view.getUint32(4, false), // Next 4 bytes as uint32
    view.getUint32(8, false), // Next 4 bytes as uint32
    view.getUint32(12, false) // Last 4 bytes as uint32
  ]
  
  // Calculate how many complete field elements we can extract after the header
  const availableBytes = buffer.length - 16
  const fieldElementCount = Math.floor(availableBytes / 32)
  
  // BN254 field modulus
  const fieldModulus = BigInt('0x30644e72e131a029b85045b68181585d97816a916871ca8d3c208c16d87cfd47')
  
  // Sample a few field elements at different positions
  const sampleElements: Array<{ offset: number, bytes: Buffer, asBigInt: bigint, isInRange: boolean }> = []
  const sampleOffsets = [16, 48, 80, buffer.length - 64, buffer.length - 32]
  
  for (const offset of sampleOffsets) {
    if (offset + 32 <= buffer.length) {
      const bytes = buffer.slice(offset, offset + 32)
      try {
        const asBigInt = BigInt(`0x${bytes.toString('hex')}`)
        const isInRange = asBigInt < fieldModulus
        sampleElements.push({ offset, bytes, asBigInt, isInRange })
      } catch (e) {
        sampleElements.push({ offset, bytes, asBigInt: BigInt(0), isInRange: true })
      }
    }
  }
  
  return {
    bufferLength: buffer.length,
    headerBytes,
    fieldElementCount,
    sampleElements
  }
}

/**
 * Get verification keys from fixture files
 */
export async function getVkeysFromFixture() {
  // Define the paths to the fixture files
  const fixtureDir = path.resolve(__dirname)
  const vkeyPaths = {
    vkey_a: path.join(fixtureDir, '1_vkey_sig_check_dsc_tbs_700_rsa_pkcs_4096_sha512.json'),
    vkey_b: path.join(fixtureDir, '2_vkey_sig_check_id_data_tbs_700_rsa_pkcs_2048_sha256.json'),
    vkey_c: path.join(fixtureDir, '3_vkey_data_check_integrity_sha256.json'),
    vkey_d: path.join(fixtureDir, '4_vkey_disclose_bytes.json')
  }

  // Read and parse each vkey file
  const vkeyData = {
    vkey_a: JSON.parse(fs.readFileSync(vkeyPaths.vkey_a, 'utf8')),
    vkey_b: JSON.parse(fs.readFileSync(vkeyPaths.vkey_b, 'utf8')),
    vkey_c: JSON.parse(fs.readFileSync(vkeyPaths.vkey_c, 'utf8')),
    vkey_d: JSON.parse(fs.readFileSync(vkeyPaths.vkey_d, 'utf8'))
  }

  // Process each vkey to convert from base64 to the required format
  const vkeys = {
    vkey_a: parseBase64VerificationKey(vkeyData.vkey_a.vkey),
    vkey_b: parseBase64VerificationKey(vkeyData.vkey_b.vkey),
    vkey_c: parseBase64VerificationKey(vkeyData.vkey_c.vkey),
    vkey_d: parseBase64VerificationKey(vkeyData.vkey_d.vkey)
  }

  return vkeys
}

/**
 * Get proofs from fixture files
 */
export async function getProofsFromFixture() {
  // Define the paths to the fixture files
  const fixtureDir = path.resolve(__dirname)
  const proofPaths = {
    proof_a: path.join(fixtureDir, '1_sig_check_dsc_tbs_700_rsa_pkcs_4096_sha512_proof.json'),
    proof_b: path.join(fixtureDir, '2_sig_check_id_data_tbs_700_rsa_pkcs_2048_sha256_proof (1).json'),
    proof_c: path.join(fixtureDir, '3_data_check_integrity_sha256_proof.json'),
    proof_d: path.join(fixtureDir, '4_disclose_some_bytes_proof.json')
  }

  // Read and parse each proof file
  const proofData = {
    proof_a: JSON.parse(fs.readFileSync(proofPaths.proof_a, 'utf8')),
    proof_b: JSON.parse(fs.readFileSync(proofPaths.proof_b, 'utf8')),
    proof_c: JSON.parse(fs.readFileSync(proofPaths.proof_c, 'utf8')),
    proof_d: JSON.parse(fs.readFileSync(proofPaths.proof_d, 'utf8'))
  }

  // Extract the proofs
  // Process the hex strings with proofToFields
    const fieldsA = proofToFields(proofData.proof_a.proof);
    const fieldsB = proofToFields(proofData.proof_b.proof);
    const fieldsC = proofToFields(proofData.proof_c.proof);
    const fieldsD = proofToFields(proofData.proof_d.proof);
  console.log("Fields A:", fieldsA.length);
  console.log("Fields B:", fieldsB.length);
  console.log("Fields C:", fieldsC.length);
  console.log("Fields D:", fieldsD.length);

  // Extract proofs and public inputs
  // proofToFields already gives us field elements in hex format
  // We need to convert these to BigInt for the contract
  const proofs = {
    proof_a: ensureProofSize(fieldsA.map(f => BigInt('0x' + f)), 459),
    proof_b: ensureProofSize(fieldsB.map(f => BigInt('0x' + f)), 459),
    proof_c: ensureProofSize(fieldsC.map(f => BigInt('0x' + f)), 459),
    proof_d: ensureProofSize(fieldsD.map(f => BigInt('0x' + f)), 459)
  }

  // Log the raw public inputs data
  console.log("Raw public inputs for proof_a:", proofData.proof_a.publicInputs);
  console.log("Raw public inputs for proof_b:", proofData.proof_b.publicInputs);
  console.log("Raw public inputs for proof_c:", proofData.proof_c.publicInputs);
  console.log("Raw public inputs for proof_d:", proofData.proof_d.publicInputs);
  
  // Extract the input values from the actual JSON files
  // From the files, we can see the actual public input values:
  // Proof A: [0] = 0x02879f386073af7114642d136f1e03acc8e9f9e24b865c7fbf9b2f95f0354373
  //          [1] = 0x2f8a00b3644fdca8dd2fbc2c8c8ffe82a8997d572ef8c4aec58d65c5a9d17f9c
  //  
  // Proof B: [0] = 0x2f8a00b3644fdca8dd2fbc2c8c8ffe82a8997d572ef8c4aec58d65c5a9d17f9c
  //          [1] = 0x2cd4f22bbe539d18de10d774ef29dd406d457de749bce33e7046719e1d5aaebb
  //
  // Proof C: [8] = 0x2cd4f22bbe539d18de10d774ef29dd406d457de749bce33e7046719e1d5aaebb
  //          [9] = 0x1102c14325466be09944ff382d86afe46bc9cb90e6e0312219303d96887e164b
  //  
  // Proof D: [0] = 0x24fa479c285778358a30940a56c6e35504cdb53d62a16ec0a15cc27f8e1a27b2
  //          [last] = 0x1bfd265994cb65a416919af9caa803b6e2c80f96a6b83a1354b37b932576829c

  // Extract the scoped nullifier from the last element of proof D public inputs
  

  // The proof chain according to the contract (main.nr) should be:
  // assert(circuitInputs.public_inputs.input_a[1] == circuitInputs.public_inputs.input_b[0]);
  // assert(circuitInputs.public_inputs.input_b[1] == circuitInputs.public_inputs.input_c[0]);
  // Note: There is a comment in the contract, but the assert is commented out
  // // assert(circuitInputs.public_inputs.input_c[1] == circuitInputs.public_inputs.input_d[0]);
  // assert(circuitInputs.public_inputs.input_d[1] == zk_id);
  
  // Format the public inputs as required by the contract
  const input_a = [
    BigInt(proofData.proof_a.publicInputs[0]), // The first element from proof A
    BigInt(proofData.proof_a.publicInputs[1])  // The second element from proof A
  ];
  
  const input_b = [
    BigInt(proofData.proof_b.publicInputs[0]), // The first element from proof B
    BigInt(proofData.proof_b.publicInputs[1])  // The second element from proof B
  ];
  
  // For proof C, there are more than 2 elements - we need element 8 and 9
  // because the first 8 elements are date-related
  const input_c = [
    BigInt(proofData.proof_c.publicInputs[8]), // The 9th element from proof C
    BigInt(proofData.proof_c.publicInputs[9])  // The 10th element from proof C
  ];
  
  // Extract the scoped nullifier from the last element of proof D public inputs
  const dInputsLength = proofData.proof_d.publicInputs.length;
  const scopedNullifier = dInputsLength > 0 ? 
    BigInt(proofData.proof_d.publicInputs[dInputsLength - 1]) : 
    BigInt(1); // Default to 1 if not found

  // For proof D, we need the first element and the last element (scoped nullifier)
  const input_d = [
    BigInt(proofData.proof_d.publicInputs[0]), // The first element from proof D
    scopedNullifier                           // The scoped nullifier (last element)
  ];

  const public_inputs = {
    input_a,
    input_b,
    input_c,
    input_d
  }

  console.log("Final public inputs being sent to contract:", {
    input_a: public_inputs.input_a.map(v => "0x" + v.toString(16)),
    input_b: public_inputs.input_b.map(v => "0x" + v.toString(16)),
    input_c: public_inputs.input_c.map(v => "0x" + v.toString(16)),
    input_d: public_inputs.input_d.map(v => "0x" + v.toString(16))
  });

  // Verify the chained inputs match as required by the contract
  console.log("Verification of linkage:");
  console.log("1. proof_a[1] === proof_b[0]:", public_inputs.input_a[1] === public_inputs.input_b[0]);
  console.log("2. proof_b[1] === proof_c[0]:", public_inputs.input_b[1] === public_inputs.input_c[0]);
  // Third check is commented out in contract
  console.log("3. (Not checked in contract) proof_c[1] === proof_d[0]:", public_inputs.input_c[1] === public_inputs.input_d[0]);
  console.log("4. proof_d[1] === scopedNullifier:", public_inputs.input_d[1] === scopedNullifier);

  return { proofs, public_inputs, scopedNullifier }
}

/**
 * Helper function to ensure an array has exactly the expected size
 */
function ensureProofSize(arr: bigint[], expectedSize: number): bigint[] {
  if (arr.length === expectedSize) {
    return arr;
  }
  
  if (arr.length < expectedSize) {
    console.log(`Padding array from ${arr.length} to ${expectedSize} elements`);
    return [...arr, ...Array(expectedSize - arr.length).fill(BigInt(0))];
  } else {
    console.log(`Truncating array from ${arr.length} to ${expectedSize} elements`);
    return arr.slice(0, expectedSize);
  }
}
