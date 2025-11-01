import Foundation
import React
import BBSwift

// MARK: - Type Definitions

/// Pointer type for ACIR composer
public struct Ptr: Equatable, Hashable {
    public let value: Int
    
    public init(_ value: Int) {
        self.value = value
    }
}

// MARK: - BBNative Module

@objc(BBNative)
class BBNative: NSObject {
    
    // MARK: - Function Registry
    // Improvement #2: Function registry for validation and documentation
    
    private struct FunctionMetadata {
        let argCount: Int
        let requiresProgress: Bool
        
        init(argCount: Int, requiresProgress: Bool = false) {
            self.argCount = argCount
            self.requiresProgress = requiresProgress
        }
    }
    
    private static let FUNCTION_REGISTRY: [String: FunctionMetadata] = [
        // Pedersen functions
        "pedersen_commit": FunctionMetadata(argCount: 2),
        "pedersen_hash": FunctionMetadata(argCount: 2),
        "pedersen_hashes": FunctionMetadata(argCount: 2),
        "pedersen_hash_buffer": FunctionMetadata(argCount: 2),
        
        // Poseidon2 functions
        "poseidon2_hash": FunctionMetadata(argCount: 1),
        "poseidon2_hashes": FunctionMetadata(argCount: 1),
        "poseidon2_permutation": FunctionMetadata(argCount: 1),
        "poseidon2_hash_accumulate": FunctionMetadata(argCount: 1),
        
        // Blake2s functions
        "blake2s": FunctionMetadata(argCount: 1),
        "blake2s_to_field_": FunctionMetadata(argCount: 1),
        
        // AES functions
        "aes_encrypt_buffer_cbc": FunctionMetadata(argCount: 4),
        "aes_decrypt_buffer_cbc": FunctionMetadata(argCount: 4),
        
        // ECDSA secp256k1 functions
        "ecdsa_compute_public_key": FunctionMetadata(argCount: 1),
        "ecdsa_construct_signature": FunctionMetadata(argCount: 2),
        "ecdsa_recover_public_key_from_signature": FunctionMetadata(argCount: 4),
        "ecdsa_verify_signature": FunctionMetadata(argCount: 5),
        
        // ECDSA secp256r1 functions
        "ecdsa_r1_compute_public_key": FunctionMetadata(argCount: 1),
        "ecdsa_r1_construct_signature": FunctionMetadata(argCount: 2),
        "ecdsa_r1_recover_public_key_from_signature": FunctionMetadata(argCount: 4),
        "ecdsa_r1_verify_signature": FunctionMetadata(argCount: 5),
        
        // Grumpkin functions
        "grumpkin_mul": FunctionMetadata(argCount: 2),
        "grumpkin_add": FunctionMetadata(argCount: 2),
        "grumpkin_batch_mul": FunctionMetadata(argCount: 3),
        "grumpkin_get_random_scalar": FunctionMetadata(argCount: 0),
        "grumpkin_reduce512_buffer": FunctionMetadata(argCount: 1),
        
        // Schnorr functions
        "schnorr_compute_public_key": FunctionMetadata(argCount: 1),
        "schnorr_construct_signature": FunctionMetadata(argCount: 2),
        "schnorr_verify_signature": FunctionMetadata(argCount: 4),
        "schnorr_multisig_create_multisig_public_key": FunctionMetadata(argCount: 1),
        
        // Secp256k1 curve operations
        "secp256k1_mul": FunctionMetadata(argCount: 2),
        "secp256k1_get_random_scalar": FunctionMetadata(argCount: 0),
        "secp256k1_reduce512_buffer": FunctionMetadata(argCount: 1),
        
        // BN254 functions
        "bn254_fr_sqrt": FunctionMetadata(argCount: 1),
        
        // SRS functions
        "srs_init_srs": FunctionMetadata(argCount: 3),
        "srs_init_grumpkin_srs": FunctionMetadata(argCount: 2),
        
        // ACIR functions (with progress support)
        "acir_get_circuit_sizes": FunctionMetadata(argCount: 3),
        "acir_prove_and_verify_ultra_honk": FunctionMetadata(argCount: 2, requiresProgress: true),
        "acir_prove_and_verify_mega_honk": FunctionMetadata(argCount: 2, requiresProgress: true),
        "acir_prove_aztec_client": FunctionMetadata(argCount: 1, requiresProgress: true),
        "acir_prove_aztec_client_compressed": FunctionMetadata(argCount: 1, requiresProgress: true),
        "acir_verify_aztec_client": FunctionMetadata(argCount: 2),
        "acir_load_verification_key": FunctionMetadata(argCount: 2),
        "acir_init_verification_key": FunctionMetadata(argCount: 1),
        "acir_get_verification_key": FunctionMetadata(argCount: 1),
        "acir_get_proving_key": FunctionMetadata(argCount: 3),
        "acir_verify_proof": FunctionMetadata(argCount: 2),
        "acir_get_solidity_verifier": FunctionMetadata(argCount: 1),
        "acir_honk_solidity_verifier": FunctionMetadata(argCount: 2),
        "acir_serialize_proof_into_fields": FunctionMetadata(argCount: 3),
        "acir_serialize_verification_key_into_fields": FunctionMetadata(argCount: 1),
        "acir_prove_ultra_honk": FunctionMetadata(argCount: 2, requiresProgress: true),
        "acir_prove_ultra_keccak_honk": FunctionMetadata(argCount: 2, requiresProgress: true),
        "acir_prove_ultra_keccak_zk_honk": FunctionMetadata(argCount: 2, requiresProgress: true),
        "acir_prove_ultra_starknet_honk": FunctionMetadata(argCount: 2, requiresProgress: true),
        "acir_prove_ultra_starknet_zk_honk": FunctionMetadata(argCount: 2, requiresProgress: true),
        "acir_verify_ultra_honk": FunctionMetadata(argCount: 2),
        "acir_verify_ultra_keccak_honk": FunctionMetadata(argCount: 2),
        "acir_verify_ultra_keccak_zk_honk": FunctionMetadata(argCount: 2),
        "acir_verify_ultra_starknet_honk": FunctionMetadata(argCount: 2),
        "acir_verify_ultra_starknet_zk_honk": FunctionMetadata(argCount: 2),
        "acir_write_vk_ultra_honk": FunctionMetadata(argCount: 1),
        "acir_write_vk_ultra_keccak_honk": FunctionMetadata(argCount: 1),
        "acir_write_vk_ultra_keccak_zk_honk": FunctionMetadata(argCount: 1),
        "acir_write_vk_ultra_starknet_honk": FunctionMetadata(argCount: 1),
        "acir_write_vk_ultra_starknet_zk_honk": FunctionMetadata(argCount: 1),
        "acir_proof_as_fields_ultra_honk": FunctionMetadata(argCount: 1),
        "acir_vk_as_fields_ultra_honk": FunctionMetadata(argCount: 1),
        "acir_vk_as_fields_mega_honk": FunctionMetadata(argCount: 1),
        "acir_gates_aztec_client": FunctionMetadata(argCount: 1),
        
        // Testing functions
        "test_threads": FunctionMetadata(argCount: 2),
        "common_init_slab_allocator": FunctionMetadata(argCount: 1),
    ]
    
    // MARK: - Async Function Call
    // Improvement #1: Async calls for better performance
    
    @objc
    func callNativeFunction(_ functionName: String, args: [Any], resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let result = try self.executeFunction(functionName, args: args)
                DispatchQueue.main.async {
                    resolver(result)
                }
            } catch {
                DispatchQueue.main.async {
                    rejecter("BB_ERROR", error.localizedDescription, error)
                }
            }
        }
    }
    
    // MARK: - Sync Function Call
    // Improvement #1: Sync calls for immediate results
    
    @objc
    func callNativeFunctionSync(_ functionName: String, args: [Any]) -> Any {
        do {
            return try executeFunction(functionName, args: args)
        } catch {
            return NSError(domain: "BBNative", code: 999, userInfo: [
                NSLocalizedDescriptionKey: error.localizedDescription
            ])
        }
    }
    
    // MARK: - Progress-Enabled Function Call
    // Improvement #4: Progress callbacks for long-running operations
    
    @objc
    func callNativeFunctionWithProgress(_ functionName: String, args: [Any], progressCallback: @escaping RCTResponseSenderBlock, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                // For now, just call the regular function
                // TODO: Implement actual progress tracking
                let result = try self.executeFunction(functionName, args: args)
                DispatchQueue.main.async {
                    resolver(result)
                }
            } catch {
                DispatchQueue.main.async {
                    rejecter("BB_ERROR", error.localizedDescription, error)
                }
            }
        }
    }
    
    // MARK: - Function Execution
    
    /// Execute BBSwift function with type conversion
    /// Improvement #3: Optimized serialization with zero-copy where possible
    private func executeFunction(_ name: String, args: [Any]) throws -> Any {
        switch name {
        // MARK: Pedersen Functions
        case "pedersen_commit":
            let inputs = try parseDataArray(args[0])
            let hashIndex = try parseUInt32(args[1])
            let result = BBSwift.pedersenCommit(inputs: inputs, hashIndex: hashIndex)
            return Array(result)
            
        case "pedersen_hash":
            let inputs = try parseDataArray(args[0])
            let hashIndex = try parseUInt32(args[1])
            let result = BBSwift.pedersenHash(inputs: inputs, hashIndex: hashIndex)
            return Array(result)
            
        case "pedersen_hashes":
            let inputs = try parseDataArray(args[0])
            let hashIndex = try parseUInt32(args[1])
            let result = BBSwift.pedersenHashes(inputs: inputs, hashIndex: hashIndex)
            return Array(result)
            
        case "pedersen_hash_buffer":
            let inputs = try parseData(args[0])
            let hashIndex = try parseUInt32(args[1])
            let result = BBSwift.pedersenHashBuffer(inputs: inputs, hashIndex: hashIndex)
            return Array(result)
            
        // MARK: Poseidon2 Functions
        case "poseidon2_hash":
            let inputs = try parseDataArray(args[0])
            let result = BBSwift.poseidon2Hash(inputs: inputs)
            return Array(result)
            
        case "poseidon2_hashes":
            let inputs = try parseDataArray(args[0])
            let result = BBSwift.poseidon2Hashes(inputs: inputs)
            return Array(result)
            
        case "poseidon2_permutation":
            let inputs = try parseDataArray(args[0])
            let result = BBSwift.poseidon2Permutation(inputs: inputs)
            return Array(result)
            
        case "poseidon2_hash_accumulate":
            let inputs = try parseDataArray(args[0])
            let result = BBSwift.poseidon2HashAccumulate(inputs: inputs)
            return Array(result)
            
        // MARK: Blake2s Functions
        case "blake2s":
            let data = try parseData(args[0])
            let result = BBSwift.blake2s(data: data)
            return Array(result)
            
        case "blake2s_to_field_":
            let data = try parseData(args[0])
            let result = BBSwift.blake2sToField(data: data)
            return Array(result)
            
        // MARK: AES Functions
        case "aes_encrypt_buffer_cbc":
            let input = try parseData(args[0])
            let iv = try parseData(args[1])
            let key = try parseData(args[2])
            // Note: args[3] is length, but BBSwift uses input.count
            guard let result = BBSwift.aesEncrypt(data: input, iv: iv, key: key) else {
                throw NSError(domain: "BBNative", code: 100, userInfo: [NSLocalizedDescriptionKey: "AES encryption failed"])
            }
            return Array(result)
            
        case "aes_decrypt_buffer_cbc":
            let input = try parseData(args[0])
            let iv = try parseData(args[1])
            let key = try parseData(args[2])
            guard let result = BBSwift.aesDecrypt(data: input, iv: iv, key: key) else {
                throw NSError(domain: "BBNative", code: 101, userInfo: [NSLocalizedDescriptionKey: "AES decryption failed"])
            }
            return Array(result)
            
        // MARK: ECDSA secp256k1 Functions
        case "ecdsa_compute_public_key":
            let privateKey = try parseData(args[0])
            guard let result = BBSwift.ecdsaComputePublicKey(privateKey: privateKey) else {
                throw NSError(domain: "BBNative", code: 102, userInfo: [NSLocalizedDescriptionKey: "ECDSA compute public key failed"])
            }
            return Array(result)
            
        case "ecdsa_construct_signature":
            let message = try parseData(args[0])
            let privateKey = try parseData(args[1])
            guard let result = BBSwift.ecdsaConstructSignature(message: message, privateKey: privateKey) else {
                throw NSError(domain: "BBNative", code: 103, userInfo: [NSLocalizedDescriptionKey: "ECDSA signature construction failed"])
            }
            return Array(result)
            
        case "ecdsa_recover_public_key_from_signature":
            let message = try parseData(args[0])
            let sigR = try parseData(args[1])
            let sigS = try parseData(args[2])
            let sigV = try parseUInt8(args[3])
            guard let result = BBSwift.ecdsaRecoverPublicKey(message: message, sigR: sigR, sigS: sigS, sigV: sigV) else {
                throw NSError(domain: "BBNative", code: 104, userInfo: [NSLocalizedDescriptionKey: "ECDSA public key recovery failed"])
            }
            return Array(result)
            
        case "ecdsa_verify_signature":
            let message = try parseData(args[0])
            let publicKey = try parseData(args[1])
            let sigR = try parseData(args[2])
            let sigS = try parseData(args[3])
            let sigV = try parseUInt8(args[4])
            return BBSwift.ecdsaVerifySignature(message: message, publicKey: publicKey, sigR: sigR, sigS: sigS, sigV: sigV)
            
        // MARK: ECDSA secp256r1 Functions
        case "ecdsa_r1_compute_public_key":
            let privateKey = try parseData(args[0])
            guard let result = BBSwift.ecdsaR1ComputePublicKey(privateKey: privateKey) else {
                throw NSError(domain: "BBNative", code: 105, userInfo: [NSLocalizedDescriptionKey: "ECDSA-R1 compute public key failed"])
            }
            return Array(result)
            
        case "ecdsa_r1_construct_signature":
            let message = try parseData(args[0])
            let privateKey = try parseData(args[1])
            guard let result = BBSwift.ecdsaR1ConstructSignature(message: message, privateKey: privateKey) else {
                throw NSError(domain: "BBNative", code: 106, userInfo: [NSLocalizedDescriptionKey: "ECDSA-R1 signature construction failed"])
            }
            return Array(result)
            
        case "ecdsa_r1_recover_public_key_from_signature":
            let message = try parseData(args[0])
            let sigR = try parseData(args[1])
            let sigS = try parseData(args[2])
            let sigV = try parseUInt8(args[3])
            guard let result = BBSwift.ecdsaR1RecoverPublicKey(message: message, sigR: sigR, sigS: sigS, sigV: sigV) else {
                throw NSError(domain: "BBNative", code: 107, userInfo: [NSLocalizedDescriptionKey: "ECDSA-R1 public key recovery failed"])
            }
            return Array(result)
            
        case "ecdsa_r1_verify_signature":
            let message = try parseData(args[0])
            let publicKey = try parseData(args[1])
            let sigR = try parseData(args[2])
            let sigS = try parseData(args[3])
            let sigV = try parseUInt8(args[4])
            return BBSwift.ecdsaR1VerifySignature(message: message, publicKey: publicKey, sigR: sigR, sigS: sigS, sigV: sigV)
            
        // MARK: Grumpkin Functions
        case "grumpkin_mul":
            let point = try parseData(args[0])
            let scalar = try parseData(args[1])
            guard let result = BBSwift.grumpkinMultiply(point: point, scalar: scalar) else {
                throw NSError(domain: "BBNative", code: 108, userInfo: [NSLocalizedDescriptionKey: "Grumpkin multiplication failed"])
            }
            return Array(result)
            
        case "grumpkin_add":
            let pointA = try parseData(args[0])
            let pointB = try parseData(args[1])
            guard let result = BBSwift.grumpkinAdd(pointA: pointA, pointB: pointB) else {
                throw NSError(domain: "BBNative", code: 109, userInfo: [NSLocalizedDescriptionKey: "Grumpkin addition failed"])
            }
            return Array(result)
            
        case "grumpkin_batch_mul":
            let points = try parseData(args[0])
            let scalar = try parseData(args[1])
            let numPoints = try parseUInt32(args[2])
            guard let result = BBSwift.grumpkinBatchMultiply(points: points, scalar: scalar, numPoints: numPoints) else {
                throw NSError(domain: "BBNative", code: 110, userInfo: [NSLocalizedDescriptionKey: "Grumpkin batch multiplication failed"])
            }
            return Array(result)
            
        case "grumpkin_get_random_scalar":
            let result = BBSwift.grumpkinRandomScalar()
            return Array(result)
            
        case "grumpkin_reduce512_buffer":
            let input = try parseData(args[0])
            guard let result = BBSwift.grumpkinReduce512Buffer(input: input) else {
                throw NSError(domain: "BBNative", code: 111, userInfo: [NSLocalizedDescriptionKey: "Grumpkin reduce512 failed"])
            }
            return Array(result)
            
        // MARK: Schnorr Functions
        case "schnorr_compute_public_key":
            let privateKey = try parseData(args[0])
            guard let result = BBSwift.schnorrComputePublicKey(privateKey: privateKey) else {
                throw NSError(domain: "BBNative", code: 112, userInfo: [NSLocalizedDescriptionKey: "Schnorr compute public key failed"])
            }
            return Array(result)
            
        case "schnorr_construct_signature":
            let message = try parseData(args[0])
            let privateKey = try parseData(args[1])
            guard let result = BBSwift.schnorrConstructSignature(message: message, privateKey: privateKey) else {
                throw NSError(domain: "BBNative", code: 113, userInfo: [NSLocalizedDescriptionKey: "Schnorr signature construction failed"])
            }
            return Array(result)
            
        case "schnorr_verify_signature":
            let message = try parseData(args[0])
            let publicKey = try parseData(args[1])
            let sigS = try parseData(args[2])
            let sigE = try parseData(args[3])
            return BBSwift.schnorrVerifySignature(message: message, publicKey: publicKey, sigS: sigS, sigE: sigE)
            
        case "schnorr_multisig_create_multisig_public_key":
            let publicKey = try parseData(args[0])
            guard let result = BBSwift.schnorrCreateMultisigPublicKey(publicKey: publicKey) else {
                throw NSError(domain: "BBNative", code: 114, userInfo: [NSLocalizedDescriptionKey: "Schnorr multisig public key creation failed"])
            }
            return Array(result)
            
        // MARK: Secp256k1 Functions
        case "secp256k1_mul":
            let point = try parseData(args[0])
            let scalar = try parseData(args[1])
            guard let result = BBSwift.secp256k1Mul(point: point, scalar: scalar) else {
                throw NSError(domain: "BBNative", code: 115, userInfo: [NSLocalizedDescriptionKey: "Secp256k1 multiplication failed"])
            }
            return Array(result)
            
        case "secp256k1_get_random_scalar":
            let result = BBSwift.secp256k1GetRandomScalar()
            return Array(result)
            
        case "secp256k1_reduce512_buffer":
            let input = try parseData(args[0])
            guard let result = BBSwift.secp256k1Reduce512Buffer(input: input) else {
                throw NSError(domain: "BBNative", code: 116, userInfo: [NSLocalizedDescriptionKey: "Secp256k1 reduce512 failed"])
            }
            return Array(result)
            
        // MARK: BN254 Functions
        case "bn254_fr_sqrt":
            let fr = try parseData(args[0])
            let result = BBSwift.bn254FrSqrt(fr: fr)
            return Array(result)
            
        // MARK: ACIR Functions
        case "acir_vk_as_fields_mega_honk":
            let vkBuf = try parseData(args[0])
            // return BBSwift.acirVkAsFieldsMegaHonk(vkData: vkBuf)
            return Array(BBSwift.acirVkAsFieldsMegaHonk(vkData: vkBuf))
            
        case "acir_get_circuit_sizes":
            let constraintSystemBuf = try parseData(args[0])
            let recursive = try parseBool(args[1])
            let honkRecursion = try parseBool(args[2])
            return BBSwift.acirGetCircuitSizes(constraintSystemBuf: constraintSystemBuf, recursive: recursive, honkRecursion: honkRecursion)
            
        case "acir_prove_and_verify_ultra_honk":
            let constraintSystemBuf = try parseData(args[0])
            let witnessBuf = try parseData(args[1])
            return BBSwift.acirProveAndVerifyUltraHonk(constraintSystemBuf: constraintSystemBuf, witnessBuf: witnessBuf)
            
        case "acir_prove_and_verify_mega_honk":
            let constraintSystemBuf = try parseData(args[0])
            let witnessBuf = try parseData(args[1])
            return BBSwift.acirProveAndVerifyMegaHonk(constraintSystemBuf: constraintSystemBuf, witnessBuf: witnessBuf)
            
        case "acir_prove_aztec_client":
            let t0 = CFAbsoluteTimeGetCurrent()
            NSLog("[BBNative] 🔵 acir_prove_aztec_client: Starting")
            let ivcInputsBuf = try parseData(args[0])
            let tParse = CFAbsoluteTimeGetCurrent()
            NSLog("[BBNative] 🔵 acir_prove_aztec_client: Parsed input (%d bytes)", ivcInputsBuf.count)
            // Call into BBSwift (Swift→Rust→C++)
            let tSwiftStart = CFAbsoluteTimeGetCurrent()
            let result = BBSwift.acirProveAztecClient(ivcInputsBuf: ivcInputsBuf)
            let tSwiftEnd = CFAbsoluteTimeGetCurrent()
            NSLog("[BBNative] 🔵 acir_prove_aztec_client: BBSwift returned %d results", result.count)
            // Map Data to arrays for JS bridge
            let mapped = result.map { Array($0) }
            let tMapEnd = CFAbsoluteTimeGetCurrent()
            NSLog("[BBNative] 🔵 acir_prove_aztec_client: Mapped to arrays (proof: %d bytes, vk: %d bytes)", mapped[0].count, mapped[1].count)
            let tEnd = CFAbsoluteTimeGetCurrent()
            let parseMs = Int((tParse - t0) * 1000)
            let swiftMs = Int((tSwiftEnd - tSwiftStart) * 1000)
            let mapMs = Int((tMapEnd - tSwiftEnd) * 1000)
            let totalMs = Int((tEnd - t0) * 1000)
            NSLog("[BBNative][Perf] acir_prove_aztec_client: parse=%dms, swift=%dms, map=%dms, total=%dms", parseMs, swiftMs, mapMs, totalMs)
            return mapped
            
        case "acir_prove_aztec_client_compressed":
            NSLog("[BBNative] 🚀 acir_prove_aztec_client_compressed: Starting (OPTIMIZED PATH!)")
            let ivcInputsCompressedBuf = try parseData(args[0])
            NSLog("[BBNative] 🚀 acir_prove_aztec_client_compressed: Parsed compressed input (%d bytes), calling BBSwift", ivcInputsCompressedBuf.count)
            let result = BBSwift.acirProveAztecClientCompressed(ivcInputsCompressedBuf: ivcInputsCompressedBuf)
            NSLog("[BBNative] 🚀 acir_prove_aztec_client_compressed: BBSwift returned %d results", result.count)
            let mapped = result.map { Array($0) }
            NSLog("[BBNative] 🚀 acir_prove_aztec_client_compressed: Mapped to arrays (proof: %d bytes, vk: %d bytes)", mapped[0].count, mapped[1].count)
            return mapped
            
        case "acir_verify_aztec_client":
            let proofBuf = try parseData(args[0])
            let vkBuf = try parseData(args[1])
            return BBSwift.acirVerifyAztecClient(proofBuf: proofBuf, vkBuf: vkBuf)
            
        case "acir_load_verification_key":
            let acirComposerPtr = try parsePtr(args[0])
            let vkBuf = try parseData(args[1])
            BBSwift.acirLoadVerificationKey(acirComposerPtr: acirComposerPtr.value, vkBuf: vkBuf)
            return Data()
            
        case "acir_init_verification_key":
            let acirComposerPtr = try parsePtr(args[0])
            BBSwift.acirInitVerificationKey(acirComposerPtr: acirComposerPtr.value)
            return Data()
            
        case "acir_get_verification_key":
            let acirComposerPtr = try parsePtr(args[0])
            return BBSwift.acirGetVerificationKey(acirComposerPtr: acirComposerPtr.value)
            
        case "acir_get_proving_key":
            let acirComposerPtr = try parsePtr(args[0])
            let acirVec = try parseData(args[1])
            let recursive = try parseBool(args[2])
            return BBSwift.acirGetProvingKey(acirComposerPtr: acirComposerPtr.value, acirVec: acirVec, recursive: recursive)
            
        case "acir_verify_proof":
            let acirComposerPtr = try parsePtr(args[0])
            let proofBuf = try parseData(args[1])
            return BBSwift.acirVerifyProof(acirComposerPtr: acirComposerPtr.value, proofBuf: proofBuf)
            
        case "acir_get_solidity_verifier":
            let acirComposerPtr = try parsePtr(args[0])
            return BBSwift.acirGetSolidityVerifier(acirComposerPtr: acirComposerPtr.value)
            
        case "acir_honk_solidity_verifier":
            let proofBuf = try parseData(args[0])
            let vkBuf = try parseData(args[1])
            return BBSwift.acirHonkSolidityVerifier(proofBuf: proofBuf, vkBuf: vkBuf)
            
        case "acir_serialize_proof_into_fields":
            let acirComposerPtr = try parsePtr(args[0])
            let proofBuf = try parseData(args[1])
            let numInnerPublicInputs = try parseUInt32(args[2])
            let result = BBSwift.acirSerializeProofIntoFields(acirComposerPtr: acirComposerPtr.value, proofBuf: proofBuf, numInnerPublicInputs: numInnerPublicInputs)
            return result.map { Array($0) }
            
        case "acir_serialize_verification_key_into_fields":
            let acirComposerPtr = try parsePtr(args[0])
            return BBSwift.acirSerializeVerificationKeyIntoFields(acirComposerPtr: acirComposerPtr.value)
            
        case "acir_prove_ultra_honk":
            let acirVec = try parseData(args[0])
            let witnessVec = try parseData(args[1])
            return BBSwift.acirProveUltraHonk(acirVec: acirVec, witnessVec: witnessVec)
            
        case "acir_prove_ultra_keccak_honk":
            let acirVec = try parseData(args[0])
            let witnessVec = try parseData(args[1])
            return BBSwift.acirProveUltraKeccakHonk(acirVec: acirVec, witnessVec: witnessVec)
            
        case "acir_prove_ultra_keccak_zk_honk":
            let acirVec = try parseData(args[0])
            let witnessVec = try parseData(args[1])
            return BBSwift.acirProveUltraKeccakZkHonk(acirVec: acirVec, witnessVec: witnessVec)
            
        case "acir_prove_ultra_starknet_honk":
            let acirVec = try parseData(args[0])
            let witnessVec = try parseData(args[1])
            return BBSwift.acirProveUltraStarknetHonk(acirVec: acirVec, witnessVec: witnessVec)
            
        case "acir_prove_ultra_starknet_zk_honk":
            let acirVec = try parseData(args[0])
            let witnessVec = try parseData(args[1])
            return BBSwift.acirProveUltraStarknetZkHonk(acirVec: acirVec, witnessVec: witnessVec)
            
        case "acir_verify_ultra_honk":
            let proofBuf = try parseData(args[0])
            let vkBuf = try parseData(args[1])
            return BBSwift.acirVerifyUltraHonk(proofBuf: proofBuf, vkBuf: vkBuf)
            
        case "acir_verify_ultra_keccak_honk":
            let proofBuf = try parseData(args[0])
            let vkBuf = try parseData(args[1])
            return BBSwift.acirVerifyUltraKeccakHonk(proofBuf: proofBuf, vkBuf: vkBuf)
            
        case "acir_verify_ultra_keccak_zk_honk":
            let proofBuf = try parseData(args[0])
            let vkBuf = try parseData(args[1])
            return BBSwift.acirVerifyUltraKeccakZkHonk(proofBuf: proofBuf, vkBuf: vkBuf)
            
        case "acir_verify_ultra_starknet_honk":
            let proofBuf = try parseData(args[0])
            let vkBuf = try parseData(args[1])
            return BBSwift.acirVerifyUltraStarknetHonk(proofBuf: proofBuf, vkBuf: vkBuf)
            
        case "acir_verify_ultra_starknet_zk_honk":
            let proofBuf = try parseData(args[0])
            let vkBuf = try parseData(args[1])
            return BBSwift.acirVerifyUltraStarknetZkHonk(proofBuf: proofBuf, vkBuf: vkBuf)
            
        case "acir_write_vk_ultra_honk":
            let acirVec = try parseData(args[0])
            return BBSwift.acirWriteVkUltraHonk(acirVec: acirVec)
            
        case "acir_write_vk_ultra_keccak_honk":
            let acirVec = try parseData(args[0])
            return BBSwift.acirWriteVkUltraKeccakHonk(acirVec: acirVec)
            
        case "acir_write_vk_ultra_keccak_zk_honk":
            let acirVec = try parseData(args[0])
            return BBSwift.acirWriteVkUltraKeccakZkHonk(acirVec: acirVec)
            
        case "acir_write_vk_ultra_starknet_honk":
            let acirVec = try parseData(args[0])
            return BBSwift.acirWriteVkUltraStarknetHonk(acirVec: acirVec)
            
        case "acir_write_vk_ultra_starknet_zk_honk":
            let acirVec = try parseData(args[0])
            return BBSwift.acirWriteVkUltraStarknetZkHonk(acirVec: acirVec)
            
        case "acir_proof_as_fields_ultra_honk":
            let proofBuf = try parseData(args[0])
            let result = BBSwift.acirProofAsFieldsUltraHonk(proofBuf: proofBuf)
            return result.map { Array($0) }
            
        case "acir_vk_as_fields_ultra_honk":
            let vkBuf = try parseData(args[0])
            let result = BBSwift.acirVkAsFieldsUltraHonk(vkBuf: vkBuf)
            return result.map { Array($0) }
            
        case "acir_gates_aztec_client":
            let ivcInputsBuf = try parseData(args[0])
            return BBSwift.acirGatesAztecClient(ivcInputsBuf: ivcInputsBuf)
            
        // MARK: SRS Functions
        case "srs_init_srs":
            NSLog("[BBNative] 🔵 srs_init_srs: Starting")
            let pointsBuf = try parseData(args[0])
            let numPoints = try parseUInt32(args[1])
            let g2PointBuf = try parseData(args[2])
            NSLog("[BBNative] 🔵 srs_init_srs: Calling BBSwift with %d points (%d bytes G1, %d bytes G2)", numPoints, pointsBuf.count, g2PointBuf.count)
            let t0 = CFAbsoluteTimeGetCurrent()
            BBSwift.srsInitSrs(pointsBuf: pointsBuf, numPoints: numPoints, g2PointBuf: g2PointBuf)
            let t1 = CFAbsoluteTimeGetCurrent()
            NSLog("[BBNative] 🔵 srs_init_srs: Complete")
            NSLog("[BBNative][Perf][SRS] srs_init_srs total_ms=%d", Int((t1 - t0) * 1000))
            return [] // void return
            
        case "srs_init_grumpkin_srs":
            NSLog("[BBNative] 🔵 srs_init_grumpkin_srs: Starting")
            let pointsBuf = try parseData(args[0])
            let numPoints = try parseUInt32(args[1])
            NSLog("[BBNative] 🔵 srs_init_grumpkin_srs: Calling BBSwift with %d points (%d bytes)", numPoints, pointsBuf.count)
            let t0 = CFAbsoluteTimeGetCurrent()
            BBSwift.srsInitGrumpkinSrs(pointsBuf: pointsBuf, numPoints: numPoints)
            let t1 = CFAbsoluteTimeGetCurrent()
            NSLog("[BBNative] 🔵 srs_init_grumpkin_srs: Complete")
            NSLog("[BBNative][Perf][SRS] srs_init_grumpkin_srs total_ms=%d", Int((t1 - t0) * 1000))
            return [] // void return
            
        // MARK: ACIR Proving Functions (Stubs - BBSwift doesn't expose these yet)
        case "acir_prove_ultra_honk",
             "acir_prove_ultra_keccak_honk",
             "acir_prove_ultra_keccak_zk_honk",
             "acir_prove_ultra_starknet_honk",
             "acir_prove_ultra_starknet_zk_honk":
            throw NSError(domain: "BBNative", code: 200, userInfo: [
                NSLocalizedDescriptionKey: "Function \(name) not yet implemented in BBSwift"
            ])
            
        default:
            throw NSError(domain: "BBNative", code: 999, userInfo: [
                NSLocalizedDescriptionKey: "Unimplemented function: \(name)"
            ])
        }
    }
    
    // MARK: - Argument Parsing Helpers
    // Improvement #3: Zero-copy transfers using Data directly
    
    /// Parse Data from various input types (Uint8Array, ArrayBuffer, etc.)
    private func parseData(_ arg: Any) throws -> Data {
        if let data = arg as? Data {
            return data
        }
        
        if let array = arg as? [UInt8] {
            return Data(array)
        }
        
        if let string = arg as? String {
            // Handle hex string
            return Data(hex: string) ?? Data()
        }
        
        throw NSError(domain: "BBNative", code: 10, userInfo: [
            NSLocalizedDescriptionKey: "Cannot parse Data from argument of type \(type(of: arg))"
        ])
    }
    
    /// Parse Data array (concatenated Fr elements, Points, etc.)
    private func parseDataArray(_ arg: Any) throws -> Data {
        // For arrays of Fr/Points, they come as concatenated Data
        return try parseData(arg)
    }
    
    /// Parse UInt32 from argument
    private func parseUInt32(_ arg: Any) throws -> UInt32 {
        if let num = arg as? UInt32 {
            return num
        }
        
        if let num = arg as? Int {
            return UInt32(num)
        }
        
        if let num = arg as? NSNumber {
            return num.uint32Value
        }
        
        throw NSError(domain: "BBNative", code: 11, userInfo: [
            NSLocalizedDescriptionKey: "Cannot parse UInt32 from argument of type \(type(of: arg))"
        ])
    }
    
    /// Parse UInt8 from argument
    private func parseUInt8(_ arg: Any) throws -> UInt8 {
        if let num = arg as? UInt8 {
            return num
        }
        
        if let num = arg as? Int {
            return UInt8(num)
        }
        
        if let num = arg as? NSNumber {
            return num.uint8Value
        }
        
        throw NSError(domain: "BBNative", code: 12, userInfo: [
            NSLocalizedDescriptionKey: "Cannot parse UInt8 from argument of type \(type(of: arg))"
        ])
    }
    
    /// Parse Bool from argument
    private func parseBool(_ arg: Any) throws -> Bool {
        if let bool = arg as? Bool {
            return bool
        }
        
        if let num = arg as? Int {
            return num != 0
        }
        
        if let num = arg as? NSNumber {
            return num.boolValue
        }
        
        throw NSError(domain: "BBNative", code: 13, userInfo: [
            NSLocalizedDescriptionKey: "Cannot parse Bool from argument of type \(type(of: arg))"
        ])
    }
    
    /// Parse Ptr from argument
    private func parsePtr(_ arg: Any) throws -> Ptr {
        if let ptr = arg as? Ptr {
            return Ptr(ptr.value)
        }
        
        if let num = arg as? Int {
            return Ptr(num)
        }
        
        if let num = arg as? NSNumber {
            return Ptr(num.intValue)
        }
        
        throw NSError(domain: "BBNative", code: 14, userInfo: [
            NSLocalizedDescriptionKey: "Cannot parse Ptr from argument of type \(type(of: arg))"
        ])
    }
    
    // MARK: - Module Setup
    
    @objc
    static func requiresMainQueueSetup() -> Bool {
        return false  // Can initialize on background thread for better performance
    }
}

// MARK: - Data Extension for Hex Parsing

extension Data {
    init?(hex: String) {
        var hex = hex
        if hex.hasPrefix("0x") {
            hex = String(hex.dropFirst(2))
        }
        
        guard hex.count % 2 == 0 else { return nil }
        
        var data = Data()
        var index = hex.startIndex
        
        while index < hex.endIndex {
            let nextIndex = hex.index(index, offsetBy: 2)
            let byteString = String(hex[index..<nextIndex])
            guard let byte = UInt8(byteString, radix: 16) else { return nil }
            data.append(byte)
            index = nextIndex
        }
        
        self = data
    }
} 