import Foundation

/// BBSwift - Swift wrapper for Barretenberg cryptographic functions
public final class BBSwift {
    
    // MARK: - ACIR Functions
    
    /// Convert verification key to fields for mega honk
    public static func acirVkAsFieldsMegaHonk(vkData: Data) -> Data? {
        let result = acir_vk_as_fields_mega_honk_swift(vkData.toFfiSlice())
        guard let resultPtr = result else { return nil }
        let vec = RustVec(ptr: resultPtr)
        return Data(vec.toArray())
    }
    
    // MARK: - AES Functions
    
    /// AES-128-CBC encryption
    public static func aesEncrypt(data: Data, iv: Data, key: Data) -> Data? {
        guard iv.count == 16, key.count == 16 else { return nil }
        
        // Apply PKCS#7 padding (same logic as @aztec/foundation)
        let blockSize = 16
        let paddingLength = blockSize - (data.count % blockSize)
        var paddedData = data
        paddedData.append(Data(repeating: UInt8(paddingLength), count: paddingLength))
        
        let result = aes_encrypt_buffer_cbc_swift(paddedData.toFfiSlice(), iv.toFfiSlice(), key.toFfiSlice())
        guard let resultPtr = result else { return nil }
        let vec = RustVec(ptr: resultPtr)
        return Data(vec.toArray())
    }
    
    /// AES-128-CBC decryption
    public static func aesDecrypt(data: Data, iv: Data, key: Data) -> Data? {
        guard iv.count == 16, key.count == 16 else { return nil }
        let result = aes_decrypt_buffer_cbc_swift(data.toFfiSlice(), iv.toFfiSlice(), key.toFfiSlice())
        guard let resultPtr = result else { return nil }
        let vec = RustVec(ptr: resultPtr)
        let decryptedWithPadding = Data(vec.toArray())
        
        // Remove PKCS#7 padding (same logic as @aztec/foundation)
        guard !decryptedWithPadding.isEmpty else { return nil }
        let paddingLength = Int(decryptedWithPadding.last!)
        guard paddingLength > 0 && paddingLength <= 16 && paddingLength <= decryptedWithPadding.count else { return nil }
        
        // Verify padding bytes are correct
        let paddingStart = decryptedWithPadding.count - paddingLength
        let paddingBytes = decryptedWithPadding.suffix(paddingLength)
        guard paddingBytes.allSatisfy({ $0 == UInt8(paddingLength) }) else { return nil }
        
        return decryptedWithPadding.prefix(paddingStart)
    }
    
    // MARK: - Blake2s Functions
    
    /// Blake2s hash function
    public static func blake2s(data: Data) -> Data {
        let result = blake2s_swift(data.toFfiSlice())
        let vec = RustVec(ptr: result!)
        return Data(vec.toArray())
    }
    
    /// Blake2s to field
    public static func blake2sToField(data: Data) -> Data {
        let result = blake2s_to_field_swift(data.toFfiSlice())
        let vec = RustVec(ptr: result!)
        return Data(vec.toArray())
    }
    
    // MARK: - ECDSA Functions (secp256k1)
    
    /// Compute ECDSA public key from private key
    public static func ecdsaComputePublicKey(privateKey: Data) -> Data? {
        guard privateKey.count == 32 else { return nil }
        let result = ecdsa_compute_public_key_swift(privateKey.toFfiSlice())
        guard let resultPtr = result else { return nil }
        let vec = RustVec(ptr: resultPtr)
        return Data(vec.toArray())
    }
    
    /// Construct ECDSA signature
    public static func ecdsaConstructSignature(message: Data, privateKey: Data) -> Data? {
        guard privateKey.count == 32 else { return nil }
        let result = ecdsa_construct_signature_swift(message.toFfiSlice(), privateKey.toFfiSlice())
        guard let resultPtr = result else { return nil }
        let vec = RustVec(ptr: resultPtr)
        return Data(vec.toArray())
    }
    
    /// Recover ECDSA public key from signature
    public static func ecdsaRecoverPublicKey(message: Data, sigR: Data, sigS: Data, sigV: UInt8) -> Data? {
        guard sigR.count == 32, sigS.count == 32 else { return nil }
        let result = ecdsa_recover_public_key_from_signature_swift(message.toFfiSlice(), sigR.toFfiSlice(), sigS.toFfiSlice(), sigV)
        guard let resultPtr = result else { return nil }
        let vec = RustVec(ptr: resultPtr)
        return Data(vec.toArray())
    }
    
    /// Verify ECDSA signature
    public static func ecdsaVerifySignature(message: Data, publicKey: Data, sigR: Data, sigS: Data, sigV: UInt8) -> Bool {
        guard publicKey.count == 64, sigR.count == 32, sigS.count == 32 else { return false }
        return ecdsa_verify_signature_swift(message.toFfiSlice(), publicKey.toFfiSlice(), sigR.toFfiSlice(), sigS.toFfiSlice(), sigV)
    }
    
    // MARK: - ECDSA Functions (secp256r1)
    
    /// Compute ECDSA-R1 public key from private key
    public static func ecdsaR1ComputePublicKey(privateKey: Data) -> Data? {
        guard privateKey.count == 32 else { return nil }
        let result = ecdsa_r_compute_public_key_swift(privateKey.toFfiSlice())
        guard let resultPtr = result else { return nil }
        let vec = RustVec(ptr: resultPtr)
        return Data(vec.toArray())
    }
    
    /// Construct ECDSA-R1 signature
    public static func ecdsaR1ConstructSignature(message: Data, privateKey: Data) -> Data? {
        guard privateKey.count == 32 else { return nil }
        let result = ecdsa_r_construct_signature_swift(message.toFfiSlice(), privateKey.toFfiSlice())
        guard let resultPtr = result else { return nil }
        let vec = RustVec(ptr: resultPtr)
        return Data(vec.toArray())
    }
    
    /// Recover ECDSA-R1 public key from signature
    public static func ecdsaR1RecoverPublicKey(message: Data, sigR: Data, sigS: Data, sigV: UInt8) -> Data? {
        guard sigR.count == 32, sigS.count == 32 else { return nil }
        let result = ecdsa_r_recover_public_key_from_signature_swift(message.toFfiSlice(), sigR.toFfiSlice(), sigS.toFfiSlice(), sigV)
        guard let resultPtr = result else { return nil }
        let vec = RustVec(ptr: resultPtr)
        return Data(vec.toArray())
    }
    
    /// Verify ECDSA-R1 signature
    public static func ecdsaR1VerifySignature(message: Data, publicKey: Data, sigR: Data, sigS: Data, sigV: UInt8) -> Bool {
        guard publicKey.count == 64, sigR.count == 32, sigS.count == 32 else { return false }
        return ecdsa_r_verify_signature_swift(message.toFfiSlice(), publicKey.toFfiSlice(), sigR.toFfiSlice(), sigS.toFfiSlice(), sigV)
    }
    
    // MARK: - Grumpkin Functions
    
    /// Grumpkin point multiplication
    public static func grumpkinMultiply(point: Data, scalar: Data) -> Data? {
        guard point.count == 64, scalar.count == 32 else { return nil }
        let result = ecc_grumpkin_mul_swift(point.toFfiSlice(), scalar.toFfiSlice())
        guard let resultPtr = result else { return nil }
        let vec = RustVec(ptr: resultPtr)
        return Data(vec.toArray())
    }
    
    /// Grumpkin point addition
    public static func grumpkinAdd(pointA: Data, pointB: Data) -> Data? {
        guard pointA.count == 64, pointB.count == 64 else { return nil }
        let result = ecc_grumpkin_add_swift(pointA.toFfiSlice(), pointB.toFfiSlice())
        guard let resultPtr = result else { return nil }
        let vec = RustVec(ptr: resultPtr)
        return Data(vec.toArray())
    }
    
    /// Grumpkin batch multiplication
    public static func grumpkinBatchMultiply(points: Data, scalar: Data, numPoints: UInt32) -> Data? {
        guard scalar.count == 32, points.count == Int(numPoints) * 64 else { return nil }
        let result = ecc_grumpkin_batch_mul_swift(points.toFfiSlice(), scalar.toFfiSlice(), numPoints)
        guard let resultPtr = result else { return nil }
        let vec = RustVec(ptr: resultPtr)
        return Data(vec.toArray())
    }
    
    /// Generate random scalar
    public static func grumpkinRandomScalar() -> Data {
        let result = ecc_grumpkin_get_random_scalar_mod_circuit_modulus_swift()
        let vec = RustVec(ptr: result!)
        return Data(vec.toArray())
    }
    
    /// Reduce 512-bit buffer modulo circuit modulus
    public static func grumpkinReduce512Buffer(input: Data) -> Data? {
        guard input.count == 64 else { return nil }
        let result = ecc_grumpkin_reduce512_buffer_mod_circuit_modulus_swift(input.toFfiSlice())
        guard let resultPtr = result else { return nil }
        let vec = RustVec(ptr: resultPtr)
        return Data(vec.toArray())
    }
    
    // MARK: - Pedersen Functions
    
    /// Pedersen commitment
    public static func pedersenCommit(inputs: Data, hashIndex: UInt32 = 0) -> Data {
        let result = pedersen_commit_swift(inputs.toFfiSlice(), hashIndex)
        let vec = RustVec(ptr: result!)
        return Data(vec.toArray())
    }
    
    /// Pedersen hash
    public static func pedersenHash(inputs: Data, hashIndex: UInt32 = 0) -> Data {
        let result = pedersen_hash_swift(inputs.toFfiSlice(), hashIndex)
        let vec = RustVec(ptr: result!)
        return Data(vec.toArray())
    }
    
    /// Pedersen hash multiple pairs
    public static func pedersenHashes(inputs: Data, hashIndex: UInt32 = 0) -> Data {
        let result = pedersen_hashes_swift(inputs.toFfiSlice(), hashIndex)
        let vec = RustVec(ptr: result!)
        return Data(vec.toArray())
    }
    
    /// Pedersen hash from raw buffer
    public static func pedersenHashBuffer(inputs: Data, hashIndex: UInt32 = 0) -> Data {
        let result = pedersen_hash_buffer_swift(inputs.toFfiSlice(), hashIndex)
        let vec = RustVec(ptr: result!)
        return Data(vec.toArray())
    }
    
    // MARK: - Poseidon2 Functions
    
    /// Poseidon2 hash
    public static func poseidon2Hash(inputs: Data) -> Data {
        let result = poseidon2_hash_swift(inputs.toFfiSlice())
        let vec = RustVec(ptr: result!)
        return Data(vec.toArray())
    }
    
    /// Poseidon2 hash multiple pairs
    public static func poseidon2Hashes(inputs: Data) -> Data {
        let result = poseidon2_hashes_swift(inputs.toFfiSlice())
        let vec = RustVec(ptr: result!)
        return Data(vec.toArray())
    }
    
    /// Poseidon2 permutation
    public static func poseidon2Permutation(inputs: Data) -> Data {
        let result = poseidon2_permutation_swift(inputs.toFfiSlice())
        let vec = RustVec(ptr: result!)
        return Data(vec.toArray())
    }
    
    // MARK: - Schnorr Functions
    
    /// Compute Schnorr public key from private key
    public static func schnorrComputePublicKey(privateKey: Data) -> Data? {
        guard privateKey.count == 32 else { return nil }
        let result = schnorr_compute_public_key_swift(privateKey.toFfiSlice())
        guard let resultPtr = result else { return nil }
        let vec = RustVec(ptr: resultPtr)
        return Data(vec.toArray())
    }
    
    /// Construct Schnorr signature
    public static func schnorrConstructSignature(message: Data, privateKey: Data) -> Data? {
        guard privateKey.count == 32 else { return nil }
        let result = schnorr_construct_signature_swift(message.toFfiSlice(), privateKey.toFfiSlice())
        guard let resultPtr = result else { return nil }
        let vec = RustVec(ptr: resultPtr)
        return Data(vec.toArray())
    }
    
    /// Verify Schnorr signature
    public static func schnorrVerifySignature(message: Data, publicKey: Data, sigS: Data, sigE: Data) -> Bool {
        guard publicKey.count == 64, sigS.count == 32, sigE.count == 32 else { return false }
        return schnorr_verify_signature_swift(message.toFfiSlice(), publicKey.toFfiSlice(), sigS.toFfiSlice(), sigE.toFfiSlice())
    }
    
    /// Create Schnorr multisig public key
    public static func schnorrCreateMultisigPublicKey(publicKey: Data) -> Data? {
        guard publicKey.count == 32 else { return nil }
        let result = schnorr_multisig_create_multisig_public_key_swift(publicKey.toFfiSlice())
        guard let resultPtr = result else { return nil }
        let vec = RustVec(ptr: resultPtr)
        return Data(vec.toArray())
    }
}

// MARK: - Convenience Extensions

public extension BBSwift {
    
    /// Create 32-byte field element from hex string
    static func fieldFromHex(_ hex: String) -> Data? {
        var hex = hex
        if hex.hasPrefix("0x") {
            hex = String(hex.dropFirst(2))
        }
        
        // Pad to 64 characters (32 bytes)
        hex = String(repeating: "0", count: max(0, 64 - hex.count)) + hex
        
        guard hex.count == 64 else { return nil }
        
        var data = Data()
        var index = hex.startIndex
        
        while index < hex.endIndex {
            let nextIndex = hex.index(index, offsetBy: 2)
            let byteString = String(hex[index..<nextIndex])
            if let byte = UInt8(byteString, radix: 16) {
                data.append(byte)
            } else {
                return nil
            }
            index = nextIndex
        }
        
        return data
    }
    
    /// Convert data to hex string
    static func dataToHex(_ data: Data) -> String {
        return data.map { String(format: "%02x", $0) }.joined()
    }
    
    /// Create point from x,y coordinates
    static func pointFromCoordinates(x: Data, y: Data) -> Data? {
        guard x.count == 32, y.count == 32 else { return nil }
        var point = Data()
        point.append(x)
        point.append(y)
        return point
    }
    
    /// Extract x,y coordinates from point
    static func coordinatesFromPoint(_ point: Data) -> (x: Data, y: Data)? {
        guard point.count == 64 else { return nil }
        let x = point.prefix(32)
        let y = point.suffix(32)
        return (x: Data(x), y: Data(y))
    }
} 