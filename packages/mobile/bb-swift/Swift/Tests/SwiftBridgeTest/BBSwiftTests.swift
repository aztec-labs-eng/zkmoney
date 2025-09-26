import XCTest
@testable import BBSwift

final class BBSwiftTests: XCTestCase {
    
    // MARK: - Test Data
    
    private let testPrivateKey = Data(repeating: 0x01, count: 32)
    private let testMessage = "Hello, BBSwift!".data(using: .utf8)!
    private let testAESKey = Data(repeating: 0x42, count: 16)
    private let testAESIV = Data(repeating: 0x24, count: 16)
    
    // MARK: - Blake2s Tests
    
    func testBlake2s() throws {
        let input = testMessage
        let hash = BBSwift.blake2s(data: input)
        
        XCTAssertEqual(hash.count, 32, "Blake2s hash should be 32 bytes")
        XCTAssertNotEqual(hash, Data(repeating: 0, count: 32), "Hash should not be all zeros")
        
        // Test deterministic behavior
        let hash2 = BBSwift.blake2s(data: input)
        XCTAssertEqual(hash, hash2, "Blake2s should be deterministic")
    }
    
    func testBlake2sToField() throws {
        let input = testMessage
        let field = BBSwift.blake2sToField(data: input)
        
        XCTAssertEqual(field.count, 32, "Blake2s field should be 32 bytes")
    }
    
    // MARK: - AES Tests
    
    func testAESEncryptDecrypt() throws {
        let plaintext = testMessage
        
        guard let encrypted = BBSwift.aesEncrypt(data: plaintext, iv: testAESIV, key: testAESKey) else {
            XCTFail("AES encryption failed")
            return
        }
        
        XCTAssertNotEqual(encrypted, plaintext, "Encrypted data should differ from plaintext")
        
        guard let decrypted = BBSwift.aesDecrypt(data: encrypted, iv: testAESIV, key: testAESKey) else {
            XCTFail("AES decryption failed")
            return
        }
        
        XCTAssertEqual(decrypted, plaintext, "Decrypted data should match original plaintext")
    }
    
    func testAESInvalidKeySize() throws {
        let shortKey = Data(repeating: 0x42, count: 8)
        let result = BBSwift.aesEncrypt(data: testMessage, iv: testAESIV, key: shortKey)
        XCTAssertNil(result, "Should fail with invalid key size")
    }
    
    // MARK: - ECDSA secp256k1 Tests
    
    func testECDSASecp256k1KeyGeneration() throws {
        guard let publicKey = BBSwift.ecdsaComputePublicKey(privateKey: testPrivateKey) else {
            XCTFail("Failed to compute ECDSA public key")
            return
        }
        
        XCTAssertEqual(publicKey.count, 64, "ECDSA public key should be 64 bytes")
    }
    
    func testECDSASecp256k1SignAndVerify() throws {
        guard let publicKey = BBSwift.ecdsaComputePublicKey(privateKey: testPrivateKey) else {
            XCTFail("Failed to compute ECDSA public key")
            return
        }
        
        guard let signature = BBSwift.ecdsaConstructSignature(message: testMessage, privateKey: testPrivateKey) else {
            XCTFail("Failed to create ECDSA signature")
            return
        }
        
        XCTAssertEqual(signature.count, 65, "ECDSA signature should be 65 bytes (r + s + v)")
        
        let sigR = signature.prefix(32)
        let sigS = signature.dropFirst(32).prefix(32)
        let sigV = signature[64]
        
        let isValid = BBSwift.ecdsaVerifySignature(
            message: testMessage,
            publicKey: publicKey,
            sigR: Data(sigR),
            sigS: Data(sigS),
            sigV: sigV
        )
        
        XCTAssertTrue(isValid, "ECDSA signature should be valid")
    }
    
    func testECDSASecp256k1Recovery() throws {
        guard let signature = BBSwift.ecdsaConstructSignature(message: testMessage, privateKey: testPrivateKey) else {
            XCTFail("Failed to create ECDSA signature")
            return
        }
        
        let sigR = signature.prefix(32)
        let sigS = signature.dropFirst(32).prefix(32)
        let sigV = signature[64]
        
        guard let recoveredKey = BBSwift.ecdsaRecoverPublicKey(
            message: testMessage,
            sigR: Data(sigR),
            sigS: Data(sigS),
            sigV: sigV
        ) else {
            XCTFail("Failed to recover ECDSA public key")
            return
        }
        
        guard let originalKey = BBSwift.ecdsaComputePublicKey(privateKey: testPrivateKey) else {
            XCTFail("Failed to compute original ECDSA public key")
            return
        }
        
        XCTAssertEqual(recoveredKey, originalKey, "Recovered key should match original")
    }
    
    // MARK: - ECDSA secp256r1 Tests
    
    func testECDSASecp256r1KeyGeneration() throws {
        guard let publicKey = BBSwift.ecdsaR1ComputePublicKey(privateKey: testPrivateKey) else {
            XCTFail("Failed to compute ECDSA R1 public key")
            return
        }
        
        XCTAssertEqual(publicKey.count, 64, "ECDSA R1 public key should be 64 bytes")
    }
    
    // MARK: - Grumpkin Tests
    
    func testGrumpkinRandomScalar() throws {
        let scalar1 = BBSwift.grumpkinRandomScalar()
        let scalar2 = BBSwift.grumpkinRandomScalar()
        
        XCTAssertEqual(scalar1.count, 32, "Random scalar should be 32 bytes")
        XCTAssertEqual(scalar2.count, 32, "Random scalar should be 32 bytes")
        XCTAssertNotEqual(scalar1, scalar2, "Random scalars should be different")
    }
    
    func testGrumpkinReduce512Buffer() throws {
        let input = Data(repeating: 0xFF, count: 64)
        
        guard let result = BBSwift.grumpkinReduce512Buffer(input: input) else {
            XCTFail("Failed to reduce 512-bit buffer")
            return
        }
        
        XCTAssertEqual(result.count, 32, "Reduced result should be 32 bytes")
    }
    
    // MARK: - Pedersen Tests
    
    func testPedersenHash() throws {
        // Create test input (64 bytes = 2 field elements)
        let input = Data(repeating: 0x01, count: 64)
        
        let hash1 = BBSwift.pedersenHash(inputs: input, hashIndex: 0)
        let hash2 = BBSwift.pedersenHash(inputs: input, hashIndex: 0)
        
        XCTAssertEqual(hash1.count, 32, "Pedersen hash should be 32 bytes")
        XCTAssertEqual(hash1, hash2, "Pedersen hash should be deterministic")
        
        // Test with different hash index
        let hash3 = BBSwift.pedersenHash(inputs: input, hashIndex: 1)
        XCTAssertNotEqual(hash1, hash3, "Different hash indices should produce different results")
    }
    
    func testPedersenCommit() throws {
        let input = Data(repeating: 0x01, count: 64)
        
        let commitment = BBSwift.pedersenCommit(inputs: input, hashIndex: 0)
        
        XCTAssertEqual(commitment.count, 64, "Pedersen commitment should be 64 bytes (point)")
    }
    
    func testPedersenHashBuffer() throws {
        let input = testMessage
        
        let hash = BBSwift.pedersenHashBuffer(inputs: input, hashIndex: 0)
        
        XCTAssertEqual(hash.count, 32, "Pedersen hash buffer should be 32 bytes")
    }
    
    // MARK: - Poseidon2 Tests
    
    func testPoseidon2Hash() throws {
        let input = Data(repeating: 0x01, count: 64) // 2 field elements
        
        let hash1 = BBSwift.poseidon2Hash(inputs: input)
        let hash2 = BBSwift.poseidon2Hash(inputs: input)
        
        XCTAssertEqual(hash1.count, 32, "Poseidon2 hash should be 32 bytes")
        XCTAssertEqual(hash1, hash2, "Poseidon2 hash should be deterministic")
    }
    
    func testPoseidon2Hashes() throws {
        let input = Data(repeating: 0x01, count: 128) // 4 field elements (2 pairs)
        
        let hashes = BBSwift.poseidon2Hashes(inputs: input)
        
        XCTAssertEqual(hashes.count, 64, "Should return 2 hashes (32 bytes each)")
    }
    
    func testPoseidon2Permutation() throws {
        let input = Data(repeating: 0x01, count: 64) // 2 field elements
        
        let permutation = BBSwift.poseidon2Permutation(inputs: input)
        
        XCTAssertGreaterThan(permutation.count, 0, "Permutation should return data")
        XCTAssert(permutation.count % 32 == 0, "Permutation should return field elements (multiples of 32 bytes)")
    }
    
    // MARK: - Schnorr Tests
    
    func testSchnorrKeyGeneration() throws {
        guard let publicKey = BBSwift.schnorrComputePublicKey(privateKey: testPrivateKey) else {
            XCTFail("Failed to compute Schnorr public key")
            return
        }
        
        XCTAssertEqual(publicKey.count, 64, "Schnorr public key should be 64 bytes")
    }
    
    func testSchnorrSignAndVerify() throws {
        guard let publicKey = BBSwift.schnorrComputePublicKey(privateKey: testPrivateKey) else {
            XCTFail("Failed to compute Schnorr public key")
            return
        }
        
        guard let signature = BBSwift.schnorrConstructSignature(message: testMessage, privateKey: testPrivateKey) else {
            XCTFail("Failed to create Schnorr signature")
            return
        }
        
        XCTAssertEqual(signature.count, 64, "Schnorr signature should be 64 bytes (s + e)")
        
        let sigS = signature.prefix(32)
        let sigE = signature.suffix(32)
        
        let isValid = BBSwift.schnorrVerifySignature(
            message: testMessage,
            publicKey: publicKey,
            sigS: Data(sigS),
            sigE: Data(sigE)
        )
        
        XCTAssertTrue(isValid, "Schnorr signature should be valid")
    }
    
    func testSchnorrMultisigPublicKey() throws {
        let publicKey = Data(repeating: 0x01, count: 32)
        
        guard let multisigKey = BBSwift.schnorrCreateMultisigPublicKey(publicKey: publicKey) else {
            XCTFail("Failed to create multisig public key")
            return
        }
        
        XCTAssertEqual(multisigKey.count, 128, "Multisig public key should be 128 bytes")
    }
    
    // MARK: - Utility Tests
    
    func testHexConversion() throws {
        let hexString = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
        
        guard let data = BBSwift.fieldFromHex(hexString) else {
            XCTFail("Failed to convert hex to field")
            return
        }
        
        XCTAssertEqual(data.count, 32, "Field should be 32 bytes")
        
        let convertedHex = BBSwift.dataToHex(data)
        XCTAssertEqual(convertedHex.lowercased(), hexString.lowercased(), "Hex conversion should be reversible")
    }
    
    func testHexPadding() throws {
        let shortHex = "123"
        
        guard let data = BBSwift.fieldFromHex(shortHex) else {
            XCTFail("Failed to convert short hex to field")
            return
        }
        
        XCTAssertEqual(data.count, 32, "Field should be 32 bytes even with short input")
        
        let convertedHex = BBSwift.dataToHex(data)
        XCTAssertTrue(convertedHex.hasPrefix("00000000000000000000000000000000000000000000000000000000000001"), "Should be zero-padded")
    }
    
    func testPointCoordinates() throws {
        let x = Data(repeating: 0x01, count: 32)
        let y = Data(repeating: 0x02, count: 32)
        
        guard let point = BBSwift.pointFromCoordinates(x: x, y: y) else {
            XCTFail("Failed to create point from coordinates")
            return
        }
        
        XCTAssertEqual(point.count, 64, "Point should be 64 bytes")
        
        guard let coordinates = BBSwift.coordinatesFromPoint(point) else {
            XCTFail("Failed to extract coordinates from point")
            return
        }
        
        XCTAssertEqual(coordinates.x, x, "X coordinate should match")
        XCTAssertEqual(coordinates.y, y, "Y coordinate should match")
    }
    
    // MARK: - Error Handling Tests
    
    func testInvalidInputSizes() throws {
        // Test invalid private key size
        let shortKey = Data(repeating: 0x01, count: 16)
        XCTAssertNil(BBSwift.ecdsaComputePublicKey(privateKey: shortKey))
        XCTAssertNil(BBSwift.schnorrComputePublicKey(privateKey: shortKey))
        
        // Test invalid point size
        let shortPoint = Data(repeating: 0x01, count: 32)
        let scalar = Data(repeating: 0x02, count: 32)
        XCTAssertNil(BBSwift.grumpkinMultiply(point: shortPoint, scalar: scalar))
        
        // Test invalid scalar size
        let point = Data(repeating: 0x01, count: 64)
        let shortScalar = Data(repeating: 0x02, count: 16)
        XCTAssertNil(BBSwift.grumpkinMultiply(point: point, scalar: shortScalar))
    }
} 