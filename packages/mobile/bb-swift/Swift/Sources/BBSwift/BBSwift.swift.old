import Foundation

/// BBSwift - Swift wrapper for Barretenberg cryptographic functions
public final class BBSwift {
    
    // MARK: - System Diagnostics
    
    /// Print system information and multithreading capabilities
    public static func printSystemDiagnostics() {
        NSLog("[BBSwift] 🔍 System Diagnostics:")
        NSLog("[BBSwift] 📱 Device: iOS")
        NSLog("[BBSwift] 🧵 Processor Count: %d cores", ProcessInfo.processInfo.processorCount)
        NSLog("[BBSwift] 🧵 Active Processor Count: %d cores", ProcessInfo.processInfo.activeProcessorCount)
        NSLog("[BBSwift] 💾 Physical Memory: %.2f GB", Double(ProcessInfo.processInfo.physicalMemory) / 1_073_741_824.0)
        
        // Check build configuration
        #if DEBUG
        NSLog("[BBSwift] 🔧 Build Mode: DEBUG")
        #else
        NSLog("[BBSwift] 🔧 Build Mode: RELEASE")
        #endif
        
        NSLog("[BBSwift] ✅ BBSwift initialized and ready")
        NSLog("[BBSwift] 💡 Multithreading: Barretenberg will use custom thread pool for parallel operations")
    }
    
    // MARK: - ACIR Functions
    
    /// Convert verification key to fields for mega honk
    public static func acirVkAsFieldsMegaHonk(vkData: Data) -> Data {
        let result = acir_vk_as_fields_mega_honk_swift(vkData.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    // MARK: - AES Functions
    
    /// AES encrypt
    public static func aesEncrypt(data: Data, iv: Data, key: Data) -> Data? {
        let result = aes_encrypt_buffer_cbc_swift(data.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, iv.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, key.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    /// AES decrypt
    public static func aesDecrypt(data: Data, iv: Data, key: Data) -> Data? {
        let result = aes_decrypt_buffer_cbc_swift(data.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, iv.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, key.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    // MARK: - Blake2s Functions
    
    /// Blake2s hash
    public static func blake2s(data: Data) -> Data {
        let result = blake2s_swift(data.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    /// Blake2s to field
    public static func blake2sToField(data: Data) -> Data {
        let result = blake2s_to_field_swift(data.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    // MARK: - BN254 Field Operations
    
    /// BN254 field sqrt
    public static func bn254FrSqrt(fr: Data) -> Data {
        let result = bn254_fr_sqrt_swift(fr.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    // MARK: - ECDSA Functions (secp256k1)
    
    /// ECDSA compute public key
    public static func ecdsaComputePublicKey(privateKey: Data) -> Data? {
        let result = ecdsa_compute_public_key_swift(privateKey.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    /// ECDSA construct signature
    public static func ecdsaConstructSignature(message: Data, privateKey: Data) -> Data? {
        let result = ecdsa_construct_signature_swift(message.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, privateKey.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    /// ECDSA recover public key from signature
    public static func ecdsaRecoverPublicKey(message: Data, sigR: Data, sigS: Data, sigV: UInt8) -> Data? {
        let result = ecdsa_recover_public_key_from_signature_swift(message.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, sigR.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, sigS.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, sigV)
        return Data(Array(result))
    }
    
    /// ECDSA verify signature
    public static func ecdsaVerifySignature(message: Data, publicKey: Data, sigR: Data, sigS: Data, sigV: UInt8) -> Bool {
        return ecdsa_verify_signature_swift(message.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, publicKey.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, sigR.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, sigS.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, sigV)
    }
    
    // MARK: - ECDSA R1 Functions
    
    /// ECDSA R1 compute public key
    public static func ecdsaR1ComputePublicKey(privateKey: Data) -> Data? {
        let result = ecdsa_r_compute_public_key_swift(privateKey.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    /// ECDSA R1 construct signature
    public static func ecdsaR1ConstructSignature(message: Data, privateKey: Data) -> Data? {
        let result = ecdsa_r_construct_signature_swift(message.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, privateKey.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    /// ECDSA R1 recover public key from signature
    public static func ecdsaR1RecoverPublicKey(message: Data, sigR: Data, sigS: Data, sigV: UInt8) -> Data? {
        let result = ecdsa_r_recover_public_key_from_signature_swift(message.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, sigR.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, sigS.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, sigV)
        return Data(Array(result))
    }
    
    /// ECDSA R1 verify signature
    public static func ecdsaR1VerifySignature(message: Data, publicKey: Data, sigR: Data, sigS: Data, sigV: UInt8) -> Bool {
        return ecdsa_r_verify_signature_swift(message.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, publicKey.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, sigR.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, sigS.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, sigV)
    }
    
    // MARK: - Grumpkin Functions
    
    /// Grumpkin multiply
    public static func grumpkinMultiply(point: Data, scalar: Data) -> Data? {
        let result = ecc_grumpkin_mul_swift(point.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, scalar.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    /// Grumpkin add
    public static func grumpkinAdd(pointA: Data, pointB: Data) -> Data? {
        let result = ecc_grumpkin_add_swift(pointA.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, pointB.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    /// Grumpkin batch multiply
    public static func grumpkinBatchMultiply(points: Data, scalar: Data, numPoints: UInt32) -> Data? {
        let result = ecc_grumpkin_batch_mul_swift(points.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, scalar.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, numPoints)
        return Data(Array(result))
    }
    
    /// Grumpkin random scalar
    public static func grumpkinRandomScalar() -> Data {
        let result = ecc_grumpkin_get_random_scalar_mod_circuit_modulus_swift()
        return Data(Array(result))
    }
    
    /// Grumpkin reduce 512 buffer
    public static func grumpkinReduce512Buffer(input: Data) -> Data? {
        let result = ecc_grumpkin_reduce512_buffer_mod_circuit_modulus_swift(input.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    // MARK: - Pedersen Functions
    
    /// Pedersen commit
    public static func pedersenCommit(inputs: Data, hashIndex: UInt32) -> Data {
        let result = pedersen_commit_swift(inputs.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, hashIndex)
        return Data(Array(result))
    }
    
    /// Pedersen hash
    public static func pedersenHash(inputs: Data, hashIndex: UInt32) -> Data {
        let result = pedersen_hash_swift(inputs.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, hashIndex)
        return Data(Array(result))
    }
    
    /// Pedersen hashes
    public static func pedersenHashes(inputs: Data, hashIndex: UInt32) -> Data {
        let result = pedersen_hashes_swift(inputs.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, hashIndex)
        return Data(Array(result))
    }
    
    /// Pedersen hash buffer
    public static func pedersenHashBuffer(inputs: Data, hashIndex: UInt32) -> Data {
        let result = pedersen_hash_buffer_swift(inputs.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, hashIndex)
        return Data(Array(result))
    }
    
    // MARK: - Schnorr Functions
    
    /// Schnorr compute public key
    public static func schnorrComputePublicKey(privateKey: Data) -> Data? {
        let result = schnorr_compute_public_key_swift(privateKey.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    /// Schnorr construct signature
    public static func schnorrConstructSignature(message: Data, privateKey: Data) -> Data? {
        let result = schnorr_construct_signature_swift(message.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, privateKey.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    /// Schnorr verify signature
    public static func schnorrVerifySignature(message: Data, publicKey: Data, sigS: Data, sigE: Data) -> Bool {
        return schnorr_verify_signature_swift(message.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, publicKey.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, sigS.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, sigE.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
    }
    
    /// Schnorr create multisig public key
    public static func schnorrCreateMultisigPublicKey(publicKey: Data) -> Data? {
        let result = schnorr_multisig_create_multisig_public_key_swift(publicKey.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    // MARK: - Secp256k1 Functions
    
    /// Secp256k1 multiply
    public static func secp256k1Mul(point: Data, scalar: Data) -> Data? {
        let result = ecc_secp256k1_mul_swift(point.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, scalar.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    /// Secp256k1 get random scalar
    public static func secp256k1GetRandomScalar() -> Data {
        let result = ecc_secp256k1_get_random_scalar_mod_circuit_modulus_swift()
        return Data(Array(result))
    }
    
    /// Secp256k1 reduce 512 buffer
    public static func secp256k1Reduce512Buffer(input: Data) -> Data? {
        let result = ecc_secp256k1_reduce512_buffer_mod_circuit_modulus_swift(input.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    // MARK: - Poseidon2 Functions
    
    /// Poseidon2 hash
    public static func poseidon2Hash(inputs: Data) -> Data {
        let result = poseidon2_hash_swift(inputs.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    /// Poseidon2 hashes
    public static func poseidon2Hashes(inputs: Data) -> Data {
        let result = poseidon2_hashes_swift(inputs.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    /// Poseidon2 permutation
    public static func poseidon2Permutation(inputs: Data) -> Data {
        let result = poseidon2_permutation_swift(inputs.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }
    
    /// Poseidon2 hash accumulate (stub - not available in GeneratedBridge)
    public static func poseidon2HashAccumulate(inputs: Data) -> Data {
        // For now, just use regular poseidon2Hash
        return poseidon2Hash(inputs: inputs)
    }
    
    // MARK: - ACIR Functions (Stubs - not yet implemented in Rust layer)
    
    /// ACIR get circuit sizes (stub)
    public static func acirGetCircuitSizes(constraintSystemBuf: Data, recursive: Bool, honkRecursion: Bool) -> [UInt32] {
        // Return dummy values for now
        return [1000, 2000]
    }
    
    /// ACIR prove and verify ultra honk (stub)
    public static func acirProveAndVerifyUltraHonk(constraintSystemBuf: Data, witnessBuf: Data) -> Bool {
        // Return true for now (stub)
        return true
    }
    
    /// ACIR prove and verify mega honk (stub)
    public static func acirProveAndVerifyMegaHonk(constraintSystemBuf: Data, witnessBuf: Data) -> Bool {
        // Return true for now (stub)
        return true
    }
    
    /// ACIR prove Aztec client
    public static func acirProveAztecClient(ivcInputsBuf: Data) -> [Data] {
        NSLog("[BBSwift] 🟢 acirProveAztecClient: Starting with %d bytes", ivcInputsBuf.count)
        
        // Performance monitoring: Record start time
        let startTime = Date()
        NSLog("[BBSwift] ⏱️  Starting proof generation at \(startTime)")
        
        let result = acir_prove_aztec_client_swift(ivcInputsBuf.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        
        // Performance monitoring: Calculate duration
        let duration = Date().timeIntervalSince(startTime)
        NSLog("[BBSwift] ⏱️  Proof generation completed in %.2f seconds (%.2f minutes)", duration, duration / 60.0)
        
        NSLog("[BBSwift] 🟢 acirProveAztecClient: Rust returned, extracting proof and vk")
        let proof = Data(Array(result.proof()))
        let vk = Data(Array(result.vk()))
        NSLog("[BBSwift] 🟢 acirProveAztecClient: Complete (proof: %d bytes, vk: %d bytes)", proof.count, vk.count)
        
        // Performance summary
        if duration < 120 {
            NSLog("[BBSwift] ✅ Performance: GOOD - Multithreading appears to be working!")
        } else {
            NSLog("[BBSwift] ⚠️  Performance: SLOW - Multithreading may not be enabled (expected <2 min)")
        }
        
        return [proof, vk]
    }
    
    /// ACIR prove Aztec client (OPTIMIZED - compressed input, native decompression)
    public static func acirProveAztecClientCompressed(ivcInputsCompressedBuf: Data) -> [Data] {
        NSLog("[BBSwift] 🚀 acirProveAztecClientCompressed: Starting with %d bytes (COMPRESSED!)", ivcInputsCompressedBuf.count)
        
        // Performance monitoring: Record start time
        let startTime = Date()
        NSLog("[BBSwift] ⏱️  Starting OPTIMIZED proof generation at \(startTime)")
        
        let result = acir_prove_aztec_client_compressed_swift(ivcInputsCompressedBuf.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        
        // Performance monitoring: Calculate duration
        let duration = Date().timeIntervalSince(startTime)
        NSLog("[BBSwift] ⏱️  OPTIMIZED proof generation completed in %.2f seconds (%.2f minutes)", duration, duration / 60.0)
        
        NSLog("[BBSwift] 🚀 acirProveAztecClientCompressed: Rust returned, extracting proof and vk")
        let proof = Data(Array(result.proof()))
        let vk = Data(Array(result.vk()))
        NSLog("[BBSwift] 🚀 acirProveAztecClientCompressed: Complete (proof: %d bytes, vk: %d bytes)", proof.count, vk.count)
        
        // Performance summary
        if duration < 120 {
            NSLog("[BBSwift] ✅ Performance: EXCELLENT - Native decompression + multithreading working!")
        } else {
            NSLog("[BBSwift] ⚠️  Performance: Could be better (expected <2 min)")
        }
        
        return [proof, vk]
    }
    
    /// ACIR verify Aztec client
    public static func acirVerifyAztecClient(proofBuf: Data, vkBuf: Data) -> Bool {
        return acir_verify_aztec_client_swift(
            proofBuf.withUnsafeBytes { $0.bindMemory(to: UInt8.self) },
            vkBuf.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }
        )
    }
    
    /// ACIR load verification key (stub)
    public static func acirLoadVerificationKey(acirComposerPtr: Int, vkBuf: Data) {
        // No-op for now
    }
    
    /// ACIR init verification key (stub)
    public static func acirInitVerificationKey(acirComposerPtr: Int) {
        // No-op for now
    }
    
    /// ACIR get verification key (stub)
    public static func acirGetVerificationKey(acirComposerPtr: Int) -> Data {
        // Return dummy vk
        return Data(count: 32)
    }
    
    /// ACIR get proving key (stub)
    public static func acirGetProvingKey(acirComposerPtr: Int, acirVec: Data, recursive: Bool) -> Data {
        // Return dummy pk
        return Data(count: 32)
    }
    
    /// ACIR verify proof (stub)
    public static func acirVerifyProof(acirComposerPtr: Int, proofBuf: Data) -> Bool {
        // Return true for now (stub)
        return true
    }
    
    /// ACIR get solidity verifier (stub)
    public static func acirGetSolidityVerifier(acirComposerPtr: Int) -> String {
        // Return dummy solidity code
        return "// Dummy solidity verifier"
    }
    
    /// ACIR honk solidity verifier (stub)
    public static func acirHonkSolidityVerifier(proofBuf: Data, vkBuf: Data) -> String {
        // Return dummy solidity code
        return "// Dummy honk solidity verifier"
    }
    
    /// ACIR serialize proof into fields (stub)
    public static func acirSerializeProofIntoFields(acirComposerPtr: Int, proofBuf: Data, numInnerPublicInputs: UInt32) -> [Data] {
        // Return dummy fields
        return [Data(count: 32), Data(count: 32)]
    }
    
    /// ACIR serialize verification key into fields (stub)
    public static func acirSerializeVerificationKeyIntoFields(acirComposerPtr: Int) -> ([Data], Data) {
        // Return dummy fields
        return ([Data(count: 32), Data(count: 32)], Data(count: 32))
    }
    
    /// ACIR prove ultra honk (stub)
    public static func acirProveUltraHonk(acirVec: Data, witnessVec: Data) -> Data {
        // Return dummy proof
        return Data(count: 32)
    }
    
    /// ACIR prove ultra keccak honk (stub)
    public static func acirProveUltraKeccakHonk(acirVec: Data, witnessVec: Data) -> Data {
        // Return dummy proof
        return Data(count: 32)
    }
    
    /// ACIR prove ultra keccak zk honk (stub)
    public static func acirProveUltraKeccakZkHonk(acirVec: Data, witnessVec: Data) -> Data {
        // Return dummy proof
        return Data(count: 32)
    }
    
    /// ACIR prove ultra starknet honk (stub)
    public static func acirProveUltraStarknetHonk(acirVec: Data, witnessVec: Data) -> Data {
        // Return dummy proof
        return Data(count: 32)
    }
    
    /// ACIR prove ultra starknet zk honk (stub)
    public static func acirProveUltraStarknetZkHonk(acirVec: Data, witnessVec: Data) -> Data {
        // Return dummy proof
        return Data(count: 32)
    }
    
    /// ACIR verify ultra honk (stub)
    public static func acirVerifyUltraHonk(proofBuf: Data, vkBuf: Data) -> Bool {
        // Return true for now (stub)
        return true
    }
    
    /// ACIR verify ultra keccak honk (stub)
    public static func acirVerifyUltraKeccakHonk(proofBuf: Data, vkBuf: Data) -> Bool {
        // Return true for now (stub)
        return true
    }
    
    /// ACIR verify ultra keccak zk honk (stub)
    public static func acirVerifyUltraKeccakZkHonk(proofBuf: Data, vkBuf: Data) -> Bool {
        // Return true for now (stub)
        return true
    }
    
    /// ACIR verify ultra starknet honk (stub)
    public static func acirVerifyUltraStarknetHonk(proofBuf: Data, vkBuf: Data) -> Bool {
        // Return true for now (stub)
        return true
    }
    
    /// ACIR verify ultra starknet zk honk (stub)
    public static func acirVerifyUltraStarknetZkHonk(proofBuf: Data, vkBuf: Data) -> Bool {
        // Return true for now (stub)
        return true
    }
    
    /// ACIR write vk ultra honk (stub)
    public static func acirWriteVkUltraHonk(acirVec: Data) -> Data {
        // Return dummy vk
        return Data(count: 32)
    }
    
    /// ACIR write vk ultra keccak honk (stub)
    public static func acirWriteVkUltraKeccakHonk(acirVec: Data) -> Data {
        // Return dummy vk
        return Data(count: 32)
    }
    
    /// ACIR write vk ultra keccak zk honk (stub)
    public static func acirWriteVkUltraKeccakZkHonk(acirVec: Data) -> Data {
        // Return dummy vk
        return Data(count: 32)
    }
    
    /// ACIR write vk ultra starknet honk (stub)
    public static func acirWriteVkUltraStarknetHonk(acirVec: Data) -> Data {
        // Return dummy vk
        return Data(count: 32)
    }
    
    /// ACIR write vk ultra starknet zk honk (stub)
    public static func acirWriteVkUltraStarknetZkHonk(acirVec: Data) -> Data {
        // Return dummy vk
        return Data(count: 32)
    }
    
    /// ACIR proof as fields ultra honk (stub)
    public static func acirProofAsFieldsUltraHonk(proofBuf: Data) -> [Data] {
        // Return dummy fields
        return [Data(count: 32), Data(count: 32)]
    }
    
    /// ACIR vk as fields ultra honk (stub)
    public static func acirVkAsFieldsUltraHonk(vkBuf: Data) -> [Data] {
        // Return dummy fields
        return [Data(count: 32), Data(count: 32)]
    }
    
    /// ACIR gates Aztec client
    public static func acirGatesAztecClient(ivcInputsBuf: Data) -> Data {
        let result = acir_gates_aztec_client_swift(ivcInputsBuf.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        return Data(Array(result))
    }

    // MARK: - SRS Functions

    /// SRS init SRS
    public static func srsInitSrs(pointsBuf: Data, numPoints: UInt32, g2PointBuf: Data) {
        NSLog("[BBSwift] 🟢 srsInitSrs: Starting with %d points (%d bytes G1, %d bytes G2)", numPoints, pointsBuf.count, g2PointBuf.count)
        let start = Date()
        srs_init_srs_swift(pointsBuf.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, numPoints, g2PointBuf.withUnsafeBytes { $0.bindMemory(to: UInt8.self) })
        let ms = Int(Date().timeIntervalSince(start) * 1000)
        NSLog("[BBSwift] 🟢 srsInitSrs: Complete")
        NSLog("[BBSwift][Perf][SRS] srsInitSrs total_ms=%d size_g1=%d size_g2=%d", ms, pointsBuf.count, g2PointBuf.count)
    }
    
    /// SRS init Grumpkin SRS
    public static func srsInitGrumpkinSrs(pointsBuf: Data, numPoints: UInt32) {
        NSLog("[BBSwift] 🟢 srsInitGrumpkinSrs: Starting with %d points (%d bytes)", numPoints, pointsBuf.count)
        let start = Date()
        srs_init_grumpkin_srs_swift(pointsBuf.withUnsafeBytes { $0.bindMemory(to: UInt8.self) }, numPoints)
        let ms = Int(Date().timeIntervalSince(start) * 1000)
        NSLog("[BBSwift] 🟢 srsInitGrumpkinSrs: Complete")
        NSLog("[BBSwift][Perf][SRS] srsInitGrumpkinSrs total_ms=%d size_g1=%d", ms, pointsBuf.count)
    }
}
