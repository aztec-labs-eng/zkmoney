import XCTest
import BBSwift

// Simple test to verify the library works
final class SwiftBridgeTest: XCTestCase {

    func testBlake2sHash() throws {
        let input = "Hello, World!".data(using: .utf8)!
        let hash = BBSwift.blake2s(data: input)
        
        XCTAssertEqual(hash.count, 32, "Blake2s hash should be 32 bytes")
        XCTAssertNotEqual(hash, Data(repeating: 0, count: 32), "Hash should not be all zeros")
    }
    
    func testAESEncryption() throws {
        let data = "Hello, World!".data(using: .utf8)!
        let key = Data(repeating: 0x42, count: 16)
        let iv = Data(repeating: 0x24, count: 16)
        
        guard let encrypted = BBSwift.aesEncrypt(data: data, iv: iv, key: key) else {
            XCTFail("AES encryption failed")
            return
        }
        
        XCTAssertNotEqual(encrypted, data, "Encrypted data should be different from original")
        
        guard let decrypted = BBSwift.aesDecrypt(data: encrypted, iv: iv, key: key) else {
            XCTFail("AES decryption failed")
            return
        }
        
        XCTAssertEqual(decrypted, data, "Decrypted data should match original")
    }
} 
