import Foundation
import BBSwift

// MARK: - JSON Models

struct CLIRequest: Codable {
    let functionName: String
    let args: [String] // Base64 encoded arguments
}

struct CLIResponse: Codable {
    let result: String? // Base64 encoded result
    let error: String?
}

// MARK: - Utility Extensions

extension Data {
    func toBase64() -> String {
        return self.base64EncodedString()
    }
    
    init?(fromBase64 base64String: String) {
        guard let data = Data(base64Encoded: base64String) else { return nil }
        self = data
    }
}

// MARK: - Function Mapping

func executeFunction(name: String, args: [Data]) -> Data? {
    switch name {
    // Pedersen functions
    case "pedersen_commit":
        guard args.count >= 1 else { return nil }
        let hashIndex = args.count > 1 ? args[1].withUnsafeBytes { UInt32(bigEndian: $0.load(as: UInt32.self)) } : 0
        return BBSwift.pedersenCommit(inputs: args[0], hashIndex: hashIndex)
        
    case "pedersen_hash":
        guard args.count >= 1 else { return nil }
        let hashIndex = args.count > 1 ? args[1].withUnsafeBytes { UInt32(bigEndian: $0.load(as: UInt32.self)) } : 0
        return BBSwift.pedersenHash(inputs: args[0], hashIndex: hashIndex)
        
    case "pedersen_hashes":
        guard args.count >= 1 else { return nil }
        let hashIndex = args.count > 1 ? args[1].withUnsafeBytes { UInt32(bigEndian: $0.load(as: UInt32.self)) } : 0
        return BBSwift.pedersenHashes(inputs: args[0], hashIndex: hashIndex)
        
    case "pedersen_hash_buffer":
        guard args.count >= 1 else { return nil }
        let hashIndex = args.count > 1 ? args[1].withUnsafeBytes { UInt32(bigEndian: $0.load(as: UInt32.self)) } : 0
        return BBSwift.pedersenHashBuffer(inputs: args[0], hashIndex: hashIndex)
    
    // Poseidon functions
    case "poseidon2_hash":
        guard args.count >= 1 else { return nil }
        return BBSwift.poseidon2Hash(inputs: args[0])
        
    case "poseidon2_hashes":
        guard args.count >= 1 else { return nil }
        return BBSwift.poseidon2Hashes(inputs: args[0])
        
    case "poseidon2_permutation":
        guard args.count >= 1 else { return nil }
        return BBSwift.poseidon2Permutation(inputs: args[0])
    
    // AES functions
    case "aes_encrypt_buffer_cbc":
        guard args.count >= 4 else { return nil }
        let input = args[0]
        let iv = args[1] 
        let key = args[2]
        // args[3] is length, but we can derive it from input
        return BBSwift.aesEncrypt(data: input, iv: iv, key: key)
        
    case "aes_decrypt_buffer_cbc":
        guard args.count >= 4 else { return nil }
        let input = args[0]
        let iv = args[1]
        let key = args[2]
        // args[3] is length, but we can derive it from input
        return BBSwift.aesDecrypt(data: input, iv: iv, key: key)
    
    // Blake2s functions
    case "blake2s":
        guard args.count >= 1 else { return nil }
        return BBSwift.blake2s(data: args[0])
        
    case "blake2s_to_field_":
        guard args.count >= 1 else { return nil }
        return BBSwift.blake2sToField(data: args[0])
    
    // BN254 field operations
    case "bn254_fr_sqrt":
        guard args.count >= 1 else { return nil }
        return BBSwift.bn254FrSqrt(fr: args[0])
    
    // ECDSA secp256k1 functions
    case "ecdsa_compute_public_key":
        guard args.count >= 1 else { return nil }
        return BBSwift.ecdsaComputePublicKey(privateKey: args[0])
        
    case "ecdsa_construct_signature":
        guard args.count >= 2 else { return nil }
        return BBSwift.ecdsaConstructSignature(message: args[0], privateKey: args[1])
        
    case "ecdsa_recover_public_key":
        guard args.count >= 4 else { return nil }
        let sigV = args[3].withUnsafeBytes { $0.load(as: UInt8.self) }
        return BBSwift.ecdsaRecoverPublicKey(message: args[0], sigR: args[1], sigS: args[2], sigV: sigV)
        
    case "ecdsa_verify_signature":
        guard args.count >= 5 else { return nil }
        let sigV = args[4].withUnsafeBytes { $0.load(as: UInt8.self) }
        let result = BBSwift.ecdsaVerifySignature(message: args[0], publicKey: args[1], sigR: args[2], sigS: args[3], sigV: sigV)
        return Data([result ? 1 : 0])
    
    // ECDSA secp256r1 functions
    case "ecdsa_r1_compute_public_key":
        guard args.count >= 1 else { return nil }
        return BBSwift.ecdsaR1ComputePublicKey(privateKey: args[0])
        
    case "ecdsa_r1_construct_signature":
        guard args.count >= 2 else { return nil }
        return BBSwift.ecdsaR1ConstructSignature(message: args[0], privateKey: args[1])
        
    case "ecdsa_r1_recover_public_key":
        guard args.count >= 4 else { return nil }
        let sigV = args[3].withUnsafeBytes { $0.load(as: UInt8.self) }
        return BBSwift.ecdsaR1RecoverPublicKey(message: args[0], sigR: args[1], sigS: args[2], sigV: sigV)
        
    case "ecdsa_r1_verify_signature":
        guard args.count >= 5 else { return nil }
        let sigV = args[4].withUnsafeBytes { $0.load(as: UInt8.self) }
        let result = BBSwift.ecdsaR1VerifySignature(message: args[0], publicKey: args[1], sigR: args[2], sigS: args[3], sigV: sigV)
        return Data([result ? 1 : 0])
    
    // Grumpkin functions
    case "ecc_grumpkin_mul":
        guard args.count >= 2 else { return nil }
        return BBSwift.grumpkinMultiply(point: args[0], scalar: args[1])
        
    case "ecc_grumpkin_add":
        guard args.count >= 2 else { return nil }
        return BBSwift.grumpkinAdd(pointA: args[0], pointB: args[1])
        
    case "ecc_grumpkin_batch_mul":
        guard args.count >= 3 else { return nil }
        let numPoints = args[2].withUnsafeBytes { UInt32(bigEndian: $0.load(as: UInt32.self)) }
        return BBSwift.grumpkinBatchMultiply(points: args[0], scalar: args[1], numPoints: numPoints)
        
    case "ecc_grumpkin_get_random_scalar_mod_circuit_modulus":
        return BBSwift.grumpkinRandomScalar()
        
    case "ecc_grumpkin_reduce_512_buffer_mod_circuit_modulus":
        guard args.count >= 1 else { return nil }
        return BBSwift.grumpkinReduce512Buffer(input: args[0])
        
    // Secp256k1 functions
    case "ecc_secp256k1_mul":
        guard args.count >= 2 else { return nil }
        return BBSwift.secp256k1Mul(point: args[0], scalar: args[1])
        
    case "ecc_secp256k1_get_random_scalar_mod_circuit_modulus":
        return BBSwift.secp256k1GetRandomScalar()
        
    case "ecc_secp256k1_reduce_512_buffer_mod_circuit_modulus":
        guard args.count >= 1 else { return nil }
        return BBSwift.secp256k1Reduce512Buffer(input: args[0])
    
    // Schnorr functions
    case "schnorr_compute_public_key":
        guard args.count >= 1 else { return nil }
        return BBSwift.schnorrComputePublicKey(privateKey: args[0])
        
    case "schnorr_construct_signature":
        guard args.count >= 2 else { return nil }
        return BBSwift.schnorrConstructSignature(message: args[0], privateKey: args[1])
        
    case "schnorr_verify_signature":
        guard args.count >= 4 else { return nil }
        let result = BBSwift.schnorrVerifySignature(message: args[0], publicKey: args[1], sigS: args[2], sigE: args[3])
        return Data([result ? 1 : 0])
        
    case "schnorr_create_multisig_public_key":
        guard args.count >= 1 else { return nil }
        return BBSwift.schnorrCreateMultisigPublicKey(publicKey: args[0])
    
    // ACIR functions
    case "acir_vk_as_fields_mega_honk":
        guard args.count >= 1 else { return nil }
        return BBSwift.acirVkAsFieldsMegaHonk(vkData: args[0])
    
    default:
        return nil
    }
}

// MARK: - Main CLI Logic

func main() {
    // Read JSON from stdin
    let inputData = FileHandle.standardInput.readDataToEndOfFile()
    
    guard let request = try? JSONDecoder().decode(CLIRequest.self, from: inputData) else {
        let errorResponse = CLIResponse(result: nil, error: "Invalid JSON input")
        if let responseData = try? JSONEncoder().encode(errorResponse) {
            FileHandle.standardOutput.write(responseData)
        }
        exit(1)
    }
    
    // Decode base64 arguments
    var decodedArgs: [Data] = []
    for argString in request.args {
        guard let argData = Data(fromBase64: argString) else {
            let errorResponse = CLIResponse(result: nil, error: "Invalid base64 argument: \(argString)")
            if let responseData = try? JSONEncoder().encode(errorResponse) {
                FileHandle.standardOutput.write(responseData)
            }
            exit(1)
        }
        decodedArgs.append(argData)
    }
    
    // Execute function
    guard let result = executeFunction(name: request.functionName, args: decodedArgs) else {
        let errorResponse = CLIResponse(result: nil, error: "Function '\(request.functionName)' failed or not found")
        if let responseData = try? JSONEncoder().encode(errorResponse) {
            FileHandle.standardOutput.write(responseData)
        }
        exit(1)
    }
    
    // Return success response
    let successResponse = CLIResponse(result: result.toBase64(), error: nil)
    if let responseData = try? JSONEncoder().encode(successResponse) {
        FileHandle.standardOutput.write(responseData)
    } else {
        let errorResponse = CLIResponse(result: nil, error: "Failed to encode response")
        if let responseData = try? JSONEncoder().encode(errorResponse) {
            FileHandle.standardOutput.write(responseData)
        }
        exit(1)
    }
}

// Run the CLI
main() 