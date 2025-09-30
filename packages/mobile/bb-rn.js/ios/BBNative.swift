import Foundation
import React
import BBSwift

/// Function metadata for validation and type safety
struct FunctionMetadata {
    let argCount: Int
    let requiresProgress: Bool
    
    init(argCount: Int, requiresProgress: Bool = false) {
        self.argCount = argCount
        self.requiresProgress = requiresProgress
    }
}

/// Function registry for validation and metadata
/// Improvement #4: Function Registry Pattern
private let FUNCTION_REGISTRY: [String: FunctionMetadata] = [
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
    "acir_verify_aztec_client": FunctionMetadata(argCount: 2),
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

@objc(BBNative)
class BBNative: NSObject {
    
    // MARK: - Main Async Interface
    
    /// Main async function call interface
    /// Improvement #2: Zero-copy ArrayBuffer transfers via Data
    @objc
    func callNativeFunction(
        _ functionName: String,
        args: [Any],
        resolver: @escaping RCTPromiseResolveBlock,
        rejecter: @escaping RCTPromiseRejectBlock
    ) {
        // Validate function exists in registry
        guard let metadata = FUNCTION_REGISTRY[functionName] else {
            rejecter(
                "INVALID_FUNCTION",
                "Unknown function: \(functionName). Available functions: \(FUNCTION_REGISTRY.keys.joined(separator: ", "))",
                NSError(domain: "BBNative", code: 1, userInfo: nil)
            )
            return
        }
        
        // Validate argument count
        guard args.count == metadata.argCount else {
            rejecter(
                "INVALID_ARGS",
                "Function \(functionName) expects \(metadata.argCount) arguments, got \(args.count)",
                NSError(domain: "BBNative", code: 2, userInfo: nil)
            )
            return
        }
        
        // Dispatch to background thread for async execution
        // This ensures UI remains responsive during crypto operations
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            do {
                let result = try self?.executeFunction(functionName, args: args)
                resolver(result)
            } catch {
                rejecter("BB_ERROR", error.localizedDescription, error)
            }
        }
    }
    
    // MARK: - Sync Interface (Use Sparingly)
    
    /// Synchronous function call - ONLY for very fast operations (< 1-2ms)
    /// ⚠️ WARNING: This blocks the JavaScript thread!
    @objc
    func callNativeFunctionSync(_ functionName: String, args: [Any]) -> Any? {
        do {
            return try executeFunction(functionName, args: args)
        } catch {
            print("❌ BBNative sync error: \(error.localizedDescription)")
            return nil
        }
    }
    
    // MARK: - Progress Callback Interface
    
    /// Improvement #5: Progress callbacks for long operations like ZK proving
    @objc
    func callNativeFunctionWithProgress(
        _ functionName: String,
        args: [Any],
        progressCallback: @escaping RCTResponseSenderBlock,
        resolver: @escaping RCTPromiseResolveBlock,
        rejecter: @escaping RCTPromiseRejectBlock
    ) {
        // Validate function supports progress
        guard let metadata = FUNCTION_REGISTRY[functionName], metadata.requiresProgress else {
            rejecter(
                "INVALID_PROGRESS",
                "Function \(functionName) does not support progress callbacks",
                NSError(domain: "BBNative", code: 3, userInfo: nil)
            )
            return
        }
        
        // Dispatch to background thread
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            do {
                // TODO: Implement progress tracking for proving functions
                // For now, send periodic progress updates
                progressCallback([0.25])  // 25% progress
                
                let result = try self?.executeFunction(functionName, args: args)
                
                progressCallback([1.0])  // 100% complete
                resolver(result)
            } catch {
                rejecter("BB_ERROR", error.localizedDescription, error)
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
            return BBSwift.pedersenCommit(inputs: inputs, hashIndex: hashIndex)
            
        case "pedersen_hash":
            let inputs = try parseDataArray(args[0])
            let hashIndex = try parseUInt32(args[1])
            return BBSwift.pedersenHash(inputs: inputs, hashIndex: hashIndex)
            
        case "pedersen_hashes":
            let inputs = try parseDataArray(args[0])
            let hashIndex = try parseUInt32(args[1])
            return BBSwift.pedersenHashes(inputs: inputs, hashIndex: hashIndex)
            
        case "pedersen_hash_buffer":
            let inputs = try parseData(args[0])
            let hashIndex = try parseUInt32(args[1])
            return BBSwift.pedersenHashBuffer(inputs: inputs, hashIndex: hashIndex)
            
        // MARK: Poseidon2 Functions
        case "poseidon2_hash":
            let inputs = try parseDataArray(args[0])
            return BBSwift.poseidon2Hash(inputs: inputs)
            
        case "poseidon2_hashes":
            let inputs = try parseDataArray(args[0])
            return BBSwift.poseidon2Hashes(inputs: inputs)
            
        case "poseidon2_permutation":
            let inputs = try parseDataArray(args[0])
            return BBSwift.poseidon2Permutation(inputs: inputs)
            
        // MARK: Blake2s Functions
        case "blake2s":
            let data = try parseData(args[0])
            return BBSwift.blake2s(data: data)
            
        case "blake2s_to_field_":
            let data = try parseData(args[0])
            return BBSwift.blake2sToField(data: data)
            
        // MARK: AES Functions
        case "aes_encrypt_buffer_cbc":
            let input = try parseData(args[0])
            let iv = try parseData(args[1])
            let key = try parseData(args[2])
            // Note: args[3] is length, but BBSwift uses input.count
            guard let result = BBSwift.aesEncrypt(data: input, iv: iv, key: key) else {
                throw NSError(domain: "BBNative", code: 100, userInfo: [NSLocalizedDescriptionKey: "AES encryption failed"])
            }
            return result
            
        case "aes_decrypt_buffer_cbc":
            let input = try parseData(args[0])
            let iv = try parseData(args[1])
            let key = try parseData(args[2])
            guard let result = BBSwift.aesDecrypt(data: input, iv: iv, key: key) else {
                throw NSError(domain: "BBNative", code: 101, userInfo: [NSLocalizedDescriptionKey: "AES decryption failed"])
            }
            return result
            
        // MARK: ECDSA secp256k1 Functions
        case "ecdsa_compute_public_key":
            let privateKey = try parseData(args[0])
            guard let result = BBSwift.ecdsaComputePublicKey(privateKey: privateKey) else {
                throw NSError(domain: "BBNative", code: 102, userInfo: [NSLocalizedDescriptionKey: "ECDSA compute public key failed"])
            }
            return result
            
        case "ecdsa_construct_signature":
            let message = try parseData(args[0])
            let privateKey = try parseData(args[1])
            guard let result = BBSwift.ecdsaConstructSignature(message: message, privateKey: privateKey) else {
                throw NSError(domain: "BBNative", code: 103, userInfo: [NSLocalizedDescriptionKey: "ECDSA signature construction failed"])
            }
            return result
            
        case "ecdsa_recover_public_key_from_signature":
            let message = try parseData(args[0])
            let sigR = try parseData(args[1])
            let sigS = try parseData(args[2])
            let sigV = try parseUInt8(args[3])
            guard let result = BBSwift.ecdsaRecoverPublicKey(message: message, sigR: sigR, sigS: sigS, sigV: sigV) else {
                throw NSError(domain: "BBNative", code: 104, userInfo: [NSLocalizedDescriptionKey: "ECDSA public key recovery failed"])
            }
            return result
            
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
            return result
            
        case "ecdsa_r1_construct_signature":
            let message = try parseData(args[0])
            let privateKey = try parseData(args[1])
            guard let result = BBSwift.ecdsaR1ConstructSignature(message: message, privateKey: privateKey) else {
                throw NSError(domain: "BBNative", code: 106, userInfo: [NSLocalizedDescriptionKey: "ECDSA-R1 signature construction failed"])
            }
            return result
            
        case "ecdsa_r1_recover_public_key_from_signature":
            let message = try parseData(args[0])
            let sigR = try parseData(args[1])
            let sigS = try parseData(args[2])
            let sigV = try parseUInt8(args[3])
            guard let result = BBSwift.ecdsaR1RecoverPublicKey(message: message, sigR: sigR, sigS: sigS, sigV: sigV) else {
                throw NSError(domain: "BBNative", code: 107, userInfo: [NSLocalizedDescriptionKey: "ECDSA-R1 public key recovery failed"])
            }
            return result
            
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
            return result
            
        case "grumpkin_add":
            let pointA = try parseData(args[0])
            let pointB = try parseData(args[1])
            guard let result = BBSwift.grumpkinAdd(pointA: pointA, pointB: pointB) else {
                throw NSError(domain: "BBNative", code: 109, userInfo: [NSLocalizedDescriptionKey: "Grumpkin addition failed"])
            }
            return result
            
        case "grumpkin_batch_mul":
            let points = try parseData(args[0])
            let scalar = try parseData(args[1])
            let numPoints = try parseUInt32(args[2])
            guard let result = BBSwift.grumpkinBatchMultiply(points: points, scalar: scalar, numPoints: numPoints) else {
                throw NSError(domain: "BBNative", code: 110, userInfo: [NSLocalizedDescriptionKey: "Grumpkin batch multiplication failed"])
            }
            return result
            
        case "grumpkin_get_random_scalar":
            return BBSwift.grumpkinRandomScalar()
            
        case "grumpkin_reduce512_buffer":
            let input = try parseData(args[0])
            guard let result = BBSwift.grumpkinReduce512Buffer(input: input) else {
                throw NSError(domain: "BBNative", code: 111, userInfo: [NSLocalizedDescriptionKey: "Grumpkin reduce512 failed"])
            }
            return result
            
        // MARK: Schnorr Functions
        case "schnorr_compute_public_key":
            let privateKey = try parseData(args[0])
            guard let result = BBSwift.schnorrComputePublicKey(privateKey: privateKey) else {
                throw NSError(domain: "BBNative", code: 112, userInfo: [NSLocalizedDescriptionKey: "Schnorr compute public key failed"])
            }
            return result
            
        case "schnorr_construct_signature":
            let message = try parseData(args[0])
            let privateKey = try parseData(args[1])
            guard let result = BBSwift.schnorrConstructSignature(message: message, privateKey: privateKey) else {
                throw NSError(domain: "BBNative", code: 113, userInfo: [NSLocalizedDescriptionKey: "Schnorr signature construction failed"])
            }
            return result
            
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
            return result
            
        // MARK: Secp256k1 Functions
        case "secp256k1_mul":
            let point = try parseData(args[0])
            let scalar = try parseData(args[1])
            guard let result = BBSwift.secp256k1Mul(point: point, scalar: scalar) else {
                throw NSError(domain: "BBNative", code: 115, userInfo: [NSLocalizedDescriptionKey: "Secp256k1 multiplication failed"])
            }
            return result
            
        case "secp256k1_get_random_scalar":
            return BBSwift.secp256k1GetRandomScalar()
            
        case "secp256k1_reduce512_buffer":
            let input = try parseData(args[0])
            guard let result = BBSwift.secp256k1Reduce512Buffer(input: input) else {
                throw NSError(domain: "BBNative", code: 116, userInfo: [NSLocalizedDescriptionKey: "Secp256k1 reduce512 failed"])
            }
            return result
            
        // MARK: BN254 Functions
        case "bn254_fr_sqrt":
            let fr = try parseData(args[0])
            return BBSwift.bn254FrSqrt(fr: fr)
            
        // MARK: ACIR Functions
        case "acir_vk_as_fields_mega_honk":
            let vkBuf = try parseData(args[0])
            return BBSwift.acirVkAsFieldsMegaHonk(vkData: vkBuf)
            
        // MARK: SRS Functions (No-op for now, as BBSwift doesn't expose these)
        case "srs_init_srs":
            // BBSwift doesn't expose SRS init, return empty
            return Data()
            
        case "srs_init_grumpkin_srs":
            // BBSwift doesn't expose SRS init, return empty
            return Data()
            
        // MARK: Testing Functions
        case "test_threads":
            // Not implemented in BBSwift
            return 0
            
        case "common_init_slab_allocator":
            // Not implemented in BBSwift
            return Data()
            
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