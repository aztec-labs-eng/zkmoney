import Foundation
@_exported import BBSwiftLib

/// BBSwift - Swift wrapper for Barretenberg cryptographic functions
public final class BBSwift {
    
    // MARK: - ACIR Functions
    
    /// Convert verification key to fields for mega honk
    public static func acirVkAsFieldsMegaHonk(vkData: Data) -> Data {
        let result = vkData.withUnsafeBytes { bytes in
            acir_vk_as_fields_mega_honk_swift(bytes.bindMemory(to: UInt8.self))
        }
        return Data(result.toArray())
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
        
        let result = paddedData.withUnsafeBytes { dataBytes in
            iv.withUnsafeBytes { ivBytes in
                key.withUnsafeBytes { keyBytes in
                    aes_encrypt_buffer_cbc_swift(
                        dataBytes.bindMemory(to: UInt8.self),
                        ivBytes.bindMemory(to: UInt8.self),
                        keyBytes.bindMemory(to: UInt8.self)
                    )
                }
            }
        }
        return Data(result.toArray())
    }
    
    /// AES-128-CBC decryption
    public static func aesDecrypt(data: Data, iv: Data, key: Data) -> Data? {
        guard iv.count == 16, key.count == 16 else { return nil }
        
        let result = data.withUnsafeBytes { dataBytes in
            iv.withUnsafeBytes { ivBytes in
                key.withUnsafeBytes { keyBytes in
                    aes_decrypt_buffer_cbc_swift(
                        dataBytes.bindMemory(to: UInt8.self),
                        ivBytes.bindMemory(to: UInt8.self),
                        keyBytes.bindMemory(to: UInt8.self)
                    )
                }
            }
        }
        
        let decryptedWithPadding = Data(result.toArray())
        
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
        let result = data.withUnsafeBytes { bytes in
            blake2s_swift(bytes.bindMemory(to: UInt8.self))
        }
        return Data(result.toArray())
    }
    
    /// Blake2s to field
    public static func blake2sToField(data: Data) -> Data {
        let result = data.withUnsafeBytes { bytes in
            blake2s_to_field_swift(bytes.bindMemory(to: UInt8.self))
        }
        return Data(result.toArray())
    }
    
    // MARK: - ECDSA Functions (secp256k1)
    
    /// Compute ECDSA public key from private key
    public static func ecdsaComputePublicKey(privateKey: Data) -> Data? {
        guard privateKey.count == 32 else { return nil }
        let result = privateKey.withUnsafeBytes { bytes in
            ecdsa_compute_public_key_swift(bytes.bindMemory(to: UInt8.self))
        }
        return Data(result.toArray())
    }
    
    /// Construct ECDSA signature
    public static func ecdsaConstructSignature(message: Data, privateKey: Data) -> Data? {
        guard privateKey.count == 32 else { return nil }
        let result = message.withUnsafeBytes { msgBytes in
            privateKey.withUnsafeBytes { keyBytes in
                ecdsa_construct_signature_swift(
                    msgBytes.bindMemory(to: UInt8.self),
                    keyBytes.bindMemory(to: UInt8.self)
                )
            }
        }
        return Data(result.toArray())
    }
    
    /// Recover ECDSA public key from signature
    public static func ecdsaRecoverPublicKey(message: Data, sigR: Data, sigS: Data, sigV: UInt8) -> Data? {
        guard sigR.count == 32, sigS.count == 32 else { return nil }
        let result = message.withUnsafeBytes { msgBytes in
            sigR.withUnsafeBytes { rBytes in
                sigS.withUnsafeBytes { sBytes in
                    ecdsa_recover_public_key_from_signature_swift(
                        msgBytes.bindMemory(to: UInt8.self),
                        rBytes.bindMemory(to: UInt8.self),
                        sBytes.bindMemory(to: UInt8.self),
                        sigV
                    )
                }
            }
        }
        return Data(result.toArray())
    }
    
    /// Verify ECDSA signature
    public static func ecdsaVerifySignature(message: Data, publicKey: Data, sigR: Data, sigS: Data, sigV: UInt8) -> Bool {
        guard publicKey.count == 64, sigR.count == 32, sigS.count == 32 else { return false }
        return message.withUnsafeBytes { msgBytes in
            publicKey.withUnsafeBytes { pubBytes in
                sigR.withUnsafeBytes { rBytes in
                    sigS.withUnsafeBytes { sBytes in
                        ecdsa_verify_signature_swift(
                            msgBytes.bindMemory(to: UInt8.self),
                            pubBytes.bindMemory(to: UInt8.self),
                            rBytes.bindMemory(to: UInt8.self),
                            sBytes.bindMemory(to: UInt8.self),
                            sigV
                        )
                    }
                }
            }
        }
    }
    
    // MARK: - ECDSA Functions (secp256r1)
    
    /// Compute ECDSA-R1 public key from private key
    public static func ecdsaR1ComputePublicKey(privateKey: Data) -> Data? {
        guard privateKey.count == 32 else { return nil }
        let result = privateKey.withUnsafeBytes { bytes in
            ecdsa_r_compute_public_key_swift(bytes.bindMemory(to: UInt8.self))
        }
        return Data(result.toArray())
    }
    
    /// Construct ECDSA-R1 signature
    public static func ecdsaR1ConstructSignature(message: Data, privateKey: Data) -> Data? {
        guard privateKey.count == 32 else { return nil }
        let result = message.withUnsafeBytes { msgBytes in
            privateKey.withUnsafeBytes { keyBytes in
                ecdsa_r_construct_signature_swift(
                    msgBytes.bindMemory(to: UInt8.self),
                    keyBytes.bindMemory(to: UInt8.self)
                )
            }
        }
        return Data(result.toArray())
    }
    
    /// Recover ECDSA-R1 public key from signature
    public static func ecdsaR1RecoverPublicKey(message: Data, sigR: Data, sigS: Data, sigV: UInt8) -> Data? {
        guard sigR.count == 32, sigS.count == 32 else { return nil }
        let result = message.withUnsafeBytes { msgBytes in
            sigR.withUnsafeBytes { rBytes in
                sigS.withUnsafeBytes { sBytes in
                    ecdsa_r_recover_public_key_from_signature_swift(
                        msgBytes.bindMemory(to: UInt8.self),
                        rBytes.bindMemory(to: UInt8.self),
                        sBytes.bindMemory(to: UInt8.self),
                        sigV
                    )
                }
            }
        }
        return Data(result.toArray())
    }
    
    /// Verify ECDSA-R1 signature
    public static func ecdsaR1VerifySignature(message: Data, publicKey: Data, sigR: Data, sigS: Data, sigV: UInt8) -> Bool {
        guard publicKey.count == 64, sigR.count == 32, sigS.count == 32 else { return false }
        return message.withUnsafeBytes { msgBytes in
            publicKey.withUnsafeBytes { pubBytes in
                sigR.withUnsafeBytes { rBytes in
                    sigS.withUnsafeBytes { sBytes in
                        ecdsa_r_verify_signature_swift(
                            msgBytes.bindMemory(to: UInt8.self),
                            pubBytes.bindMemory(to: UInt8.self),
                            rBytes.bindMemory(to: UInt8.self),
                            sBytes.bindMemory(to: UInt8.self),
                            sigV
                        )
                    }
                }
            }
        }
    }
    
    // MARK: - Grumpkin Functions
    
    /// Grumpkin point multiplication
    public static func grumpkinMultiply(point: Data, scalar: Data) -> Data? {
        guard point.count == 64, scalar.count == 32 else { return nil }
        let result = point.withUnsafeBytes { pointBytes in
            scalar.withUnsafeBytes { scalarBytes in
                ecc_grumpkin_mul_swift(
                    pointBytes.bindMemory(to: UInt8.self),
                    scalarBytes.bindMemory(to: UInt8.self)
                )
            }
        }
        return Data(result.toArray())
    }
    
    /// Grumpkin point addition
    public static func grumpkinAdd(pointA: Data, pointB: Data) -> Data? {
        guard pointA.count == 64, pointB.count == 64 else { return nil }
        let result = pointA.withUnsafeBytes { aBytes in
            pointB.withUnsafeBytes { bBytes in
                ecc_grumpkin_add_swift(
                    aBytes.bindMemory(to: UInt8.self),
                    bBytes.bindMemory(to: UInt8.self)
                )
            }
        }
        return Data(result.toArray())
    }
    
    /// Grumpkin batch multiplication
    public static func grumpkinBatchMultiply(points: Data, scalar: Data, numPoints: UInt32) -> Data? {
        guard scalar.count == 32, points.count == Int(numPoints) * 64 else { return nil }
        let result = points.withUnsafeBytes { pointsBytes in
            scalar.withUnsafeBytes { scalarBytes in
                ecc_grumpkin_batch_mul_swift(
                    pointsBytes.bindMemory(to: UInt8.self),
                    scalarBytes.bindMemory(to: UInt8.self),
                    numPoints
                )
            }
        }
        return Data(result.toArray())
    }
    
    /// Generate random scalar
    public static func grumpkinRandomScalar() -> Data {
        let result = ecc_grumpkin_get_random_scalar_mod_circuit_modulus_swift()
        return Data(result.toArray())
    }
    
    /// Reduce 512-bit buffer modulo circuit modulus
    public static func grumpkinReduce512Buffer(input: Data) -> Data? {
        guard input.count == 64 else { return nil }
        let result = input.withUnsafeBytes { bytes in
            ecc_grumpkin_reduce512_buffer_mod_circuit_modulus_swift(bytes.bindMemory(to: UInt8.self))
        }
        return Data(result.toArray())
    }
    
    // MARK: - Pedersen Functions
    
    /// Pedersen commitment
    public static func pedersenCommit(inputs: Data, hashIndex: UInt32 = 0) -> Data {
        let result = inputs.withUnsafeBytes { bytes in
            pedersen_commit_swift(bytes.bindMemory(to: UInt8.self), hashIndex)
        }
        return Data(result.toArray())
    }
    
    /// Pedersen hash
    public static func pedersenHash(inputs: Data, hashIndex: UInt32 = 0) -> Data {
        let result = inputs.withUnsafeBytes { bytes in
            pedersen_hash_swift(bytes.bindMemory(to: UInt8.self), hashIndex)
        }
        return Data(result.toArray())
    }
    
    /// Pedersen hash multiple pairs
    public static func pedersenHashes(inputs: Data, hashIndex: UInt32 = 0) -> Data {
        let result = inputs.withUnsafeBytes { bytes in
            pedersen_hashes_swift(bytes.bindMemory(to: UInt8.self), hashIndex)
        }
        return Data(result.toArray())
    }
    
    /// Pedersen hash from raw buffer
    public static func pedersenHashBuffer(inputs: Data, hashIndex: UInt32 = 0) -> Data {
        let result = inputs.withUnsafeBytes { bytes in
            pedersen_hash_buffer_swift(bytes.bindMemory(to: UInt8.self), hashIndex)
        }
        return Data(result.toArray())
    }
    
    // MARK: - Poseidon2 Functions
    
    /// Poseidon2 hash
    public static func poseidon2Hash(inputs: Data) -> Data {
        let result = inputs.withUnsafeBytes { bytes in
            poseidon2_hash_swift(bytes.bindMemory(to: UInt8.self))
        }
        return Data(result.toArray())
    }
    
    /// Poseidon2 hash multiple pairs
    public static func poseidon2Hashes(inputs: Data) -> Data {
        let result = inputs.withUnsafeBytes { bytes in
            poseidon2_hashes_swift(bytes.bindMemory(to: UInt8.self))
        }
        return Data(result.toArray())
    }
    
    /// Poseidon2 permutation
    public static func poseidon2Permutation(inputs: Data) -> Data {
        let result = inputs.withUnsafeBytes { bytes in
            poseidon2_permutation_swift(bytes.bindMemory(to: UInt8.self))
        }
        return Data(result.toArray())
    }
    
    // MARK: - Secp256k1 Functions
    
    /// Secp256k1 point multiplication
    public static func secp256k1Mul(point: Data, scalar: Data) -> Data? {
        guard point.count == 64, scalar.count == 32 else { return nil }
        let result = point.withUnsafeBytes { pointBytes in
            scalar.withUnsafeBytes { scalarBytes in
                ecc_secp256k1_mul_swift(
                    pointBytes.bindMemory(to: UInt8.self),
                    scalarBytes.bindMemory(to: UInt8.self)
                )
            }
        }
        return Data(result.toArray())
    }
    
    /// Generate random secp256k1 scalar
    public static func secp256k1GetRandomScalar() -> Data {
        let result = ecc_secp256k1_get_random_scalar_mod_circuit_modulus_swift()
        return Data(result.toArray())
    }
    
    /// Reduce 512-bit buffer modulo secp256k1 circuit modulus
    public static func secp256k1Reduce512Buffer(input: Data) -> Data? {
        guard input.count == 64 else { return nil }
        let result = input.withUnsafeBytes { bytes in
            ecc_secp256k1_reduce512_buffer_mod_circuit_modulus_swift(bytes.bindMemory(to: UInt8.self))
        }
        return Data(result.toArray())
    }
    
    // MARK: - Schnorr Functions
    
    /// Compute Schnorr public key from private key
    public static func schnorrComputePublicKey(privateKey: Data) -> Data? {
        guard privateKey.count == 32 else { return nil }
        let result = privateKey.withUnsafeBytes { bytes in
            schnorr_compute_public_key_swift(bytes.bindMemory(to: UInt8.self))
        }
        return Data(result.toArray())
    }
    
    /// Construct Schnorr signature
    public static func schnorrConstructSignature(message: Data, privateKey: Data) -> Data? {
        guard privateKey.count == 32 else { return nil }
        let result = message.withUnsafeBytes { msgBytes in
            privateKey.withUnsafeBytes { keyBytes in
                schnorr_construct_signature_swift(
                    msgBytes.bindMemory(to: UInt8.self),
                    keyBytes.bindMemory(to: UInt8.self)
                )
            }
        }
        return Data(result.toArray())
    }
    
    /// Verify Schnorr signature
    public static func schnorrVerifySignature(message: Data, publicKey: Data, sigS: Data, sigE: Data) -> Bool {
        guard publicKey.count == 64, sigS.count == 32, sigE.count == 32 else { return false }
        return message.withUnsafeBytes { msgBytes in
            publicKey.withUnsafeBytes { pubBytes in
                sigS.withUnsafeBytes { sBytes in
                    sigE.withUnsafeBytes { eBytes in
                        schnorr_verify_signature_swift(
                            msgBytes.bindMemory(to: UInt8.self),
                            pubBytes.bindMemory(to: UInt8.self),
                            sBytes.bindMemory(to: UInt8.self),
                            eBytes.bindMemory(to: UInt8.self)
                        )
                    }
                }
            }
        }
    }
    
    /// Create Schnorr multisig public key
    public static func schnorrCreateMultisigPublicKey(publicKey: Data) -> Data? {
        guard publicKey.count == 32 else { return nil }
        let result = publicKey.withUnsafeBytes { bytes in
            schnorr_multisig_create_multisig_public_key_swift(bytes.bindMemory(to: UInt8.self))
        }
        return Data(result.toArray())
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