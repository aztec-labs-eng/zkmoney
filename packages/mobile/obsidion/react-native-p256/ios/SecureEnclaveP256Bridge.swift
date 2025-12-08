//
//  SecureEnclaveP256Bridge.swift
//  react-native-p256
//
//  Secure Enclave P256 key management and signing for React Native
//  Bridge class callable from Objective-C++ JSI layer
//

import CryptoKit
import LocalAuthentication
import Foundation

// MARK: - Data Extensions

extension Data {
    struct HexEncodingOptions: OptionSet {
        let rawValue: Int
        static let upperCase = HexEncodingOptions(rawValue: 1 << 0)
    }

    func hexEncodedString(options: HexEncodingOptions = []) -> String {
        let format = options.contains(.upperCase) ? "%02hhX" : "%02hhx"
        return self.map { String(format: format, $0) }.joined()
    }
    
    init?(fromHexEncodedString string: String) {
        func decodeNibble(u: UInt8) -> UInt8? {
            switch(u) {
            case 0x30 ... 0x39:
                return u - 0x30
            case 0x41 ... 0x46:
                return u - 0x41 + 10
            case 0x61 ... 0x66:
                return u - 0x61 + 10
            default:
                return nil
            }
        }

        self.init(capacity: string.utf8.count/2)
        
        var iter = string.utf8.makeIterator()
        while let c1 = iter.next() {
            guard
                let val1 = decodeNibble(u: c1),
                let c2 = iter.next(),
                let val2 = decodeNibble(u: c2)
            else { return nil }
            self.append(val1 << 4 + val2)
        }
    }
}

// MARK: - BigUInt for Signature Normalization

/// P256 curve order for signature normalization
private let P256_ORDER = BigUInt("FFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551", radix: 16)!

/// Simple BigUInt for signature normalization (low-S form)
struct BigUInt: Comparable {
    private var bytes: [UInt8]
    
    init?(_ hex: String, radix: Int) {
        guard radix == 16 else { return nil }
        var cleanHex = hex
        if cleanHex.count % 2 != 0 {
            cleanHex = "0" + cleanHex
        }
        guard let data = Data(fromHexEncodedString: cleanHex) else { return nil }
        self.bytes = Array(data)
    }
    
    init(data: Data) {
        self.bytes = Array(data)
    }
    
    func toData() -> Data {
        return Data(bytes)
    }
    
    static func < (lhs: BigUInt, rhs: BigUInt) -> Bool {
        let lhsBytes = lhs.bytes
        let rhsBytes = rhs.bytes
        
        let maxLen = max(lhsBytes.count, rhsBytes.count)
        let lhsPadded = Array(repeating: UInt8(0), count: maxLen - lhsBytes.count) + lhsBytes
        let rhsPadded = Array(repeating: UInt8(0), count: maxLen - rhsBytes.count) + rhsBytes
        
        for i in 0..<maxLen {
            if lhsPadded[i] < rhsPadded[i] { return true }
            if lhsPadded[i] > rhsPadded[i] { return false }
        }
        return false
    }
    
    static func - (lhs: BigUInt, rhs: BigUInt) -> BigUInt {
        var result = [UInt8]()
        let maxLen = max(lhs.bytes.count, rhs.bytes.count)
        let lhsPadded = Array(repeating: UInt8(0), count: maxLen - lhs.bytes.count) + lhs.bytes
        let rhsPadded = Array(repeating: UInt8(0), count: maxLen - rhs.bytes.count) + rhs.bytes
        
        var borrow: Int = 0
        for i in (0..<maxLen).reversed() {
            var diff = Int(lhsPadded[i]) - Int(rhsPadded[i]) - borrow
            if diff < 0 {
                diff += 256
                borrow = 1
            } else {
                borrow = 0
            }
            result.insert(UInt8(diff), at: 0)
        }
        
        while result.count > 1 && result[0] == 0 {
            result.removeFirst()
        }
        
        return BigUInt(data: Data(result))
    }
    
    func dividedBy2() -> BigUInt {
        var result = [UInt8]()
        var carry: UInt8 = 0
        
        for byte in bytes {
            let current = UInt16(carry) << 8 | UInt16(byte)
            result.append(UInt8(current / 2))
            carry = UInt8(current % 2)
        }
        
        while result.count > 1 && result[0] == 0 {
            result.removeFirst()
        }
        
        return BigUInt(data: Data(result))
    }
}

// MARK: - Error Types

@objc public enum SecureEnclaveErrorCode: Int {
    case keyNotFound = 1
    case invalidHexMessage = 2
    case unknown = 99
}

@objc public class SecureEnclaveNSError: NSObject {
    @objc public static func keyNotFound(alias: String) -> NSError {
        return NSError(
            domain: "SecureEnclaveP256",
            code: SecureEnclaveErrorCode.keyNotFound.rawValue,
            userInfo: [NSLocalizedDescriptionKey: "No key found for alias: \(alias)"]
        )
    }
    
    @objc public static func invalidHexMessage() -> NSError {
        return NSError(
            domain: "SecureEnclaveP256",
            code: SecureEnclaveErrorCode.invalidHexMessage.rawValue,
            userInfo: [NSLocalizedDescriptionKey: "Invalid hex string for message"]
        )
    }
    
    @objc public static func fromError(_ error: Error) -> NSError {
        if let nsError = error as? NSError {
            return nsError
        }
        return NSError(
            domain: "SecureEnclaveP256",
            code: SecureEnclaveErrorCode.unknown.rawValue,
            userInfo: [NSLocalizedDescriptionKey: error.localizedDescription]
        )
    }
}

// MARK: - Bridge Class

@objc public class SecureEnclaveP256Bridge: NSObject {
    private let store = GenericPasswordStore()

    // MARK: - Public Methods (callable from ObjC++)

    @objc public func createKeyPair(accountName: String, completion: @escaping (String?, NSError?) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else {
                completion(nil, SecureEnclaveNSError.fromError(NSError(domain: "SecureEnclaveP256", code: -1, userInfo: nil)))
                return
            }
            
            do {
                NSLog("[SecureEnclaveP256] createKeyPair called for account: \(accountName)")
                
                // Check if key already exists
                if let existingKey: SecureEnclave.P256.Signing.PrivateKey = try? self.store.readKey(account: accountName) {
                    NSLog("[SecureEnclaveP256] Existing key found")
                    let publicKey = existingKey.publicKey.derRepresentation.hexEncodedString()
                    DispatchQueue.main.async {
                        completion(publicKey, nil)
                    }
                    return
                }
                
                NSLog("[SecureEnclaveP256] Creating new key pair...")
                try self.createSigningPrivkey(accountName: accountName)
                
                NSLog("[SecureEnclaveP256] Reading back key (will prompt for biometric)...")
                let signingPrivkey = try self.getSigningPrivkeyWithContext(accountName: accountName, usage: "Authenticate to create your key")
                let publicKey = signingPrivkey.publicKey.derRepresentation.hexEncodedString()
                
                NSLog("[SecureEnclaveP256] ✅ Key created successfully")
                DispatchQueue.main.async {
                    completion(publicKey, nil)
                }
            } catch {
                NSLog("[SecureEnclaveP256] ❌ Error creating key: \(error.localizedDescription)")
                DispatchQueue.main.async {
                    completion(nil, SecureEnclaveNSError.fromError(error))
                }
            }
        }
    }

    @objc public func fetchPublicKey(accountName: String, completion: @escaping (String?, NSError?) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else {
                completion(nil, SecureEnclaveNSError.fromError(NSError(domain: "SecureEnclaveP256", code: -1, userInfo: nil)))
                return
            }
            
            do {
                guard let signingPrivkey: SecureEnclave.P256.Signing.PrivateKey = try self.store.readKey(account: accountName) else {
                    DispatchQueue.main.async {
                        completion(nil, SecureEnclaveNSError.keyNotFound(alias: accountName))
                    }
                    return
                }
                let publicKey = signingPrivkey.publicKey.derRepresentation.hexEncodedString()
                
                DispatchQueue.main.async {
                    completion(publicKey, nil)
                }
            } catch {
                DispatchQueue.main.async {
                    completion(nil, SecureEnclaveNSError.fromError(error))
                }
            }
        }
    }

    @objc public func deleteKeyPair(accountName: String, completion: @escaping (Bool, NSError?) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else {
                completion(false, SecureEnclaveNSError.fromError(NSError(domain: "SecureEnclaveP256", code: -1, userInfo: nil)))
                return
            }
            
            do {
                try self.store.deleteKey(account: accountName)
                DispatchQueue.main.async {
                    completion(true, nil)
                }
            } catch {
                DispatchQueue.main.async {
                    completion(false, SecureEnclaveNSError.fromError(error))
                }
            }
        }
    }

    @objc public func sign(accountName: String, hexMessage: String, completion: @escaping (String?, String?, NSError?) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else {
                completion(nil, nil, SecureEnclaveNSError.fromError(NSError(domain: "SecureEnclaveP256", code: -1, userInfo: nil)))
                return
            }
            
            do {
                guard let message = Data(fromHexEncodedString: hexMessage) else {
                    DispatchQueue.main.async {
                        completion(nil, nil, SecureEnclaveNSError.invalidHexMessage())
                    }
                    return
                }

                NSLog("[SecureEnclaveP256] Signing with SE key for \(accountName)")
                // this "key" is not the private key. Private key never leaves the secure enclave.
                let key = try self.getSigningPrivkeyWithContext(accountName: accountName, usage: "Authenticate to sign")
                let signature = try key.signature(for: message)
                
                // Normalize to low-S form
                let (r, s) = self.normalizeSignature(signature)
                
                DispatchQueue.main.async {
                    completion(r.hexEncodedString(), s.hexEncodedString(), nil)
                }
            } catch {
                DispatchQueue.main.async {
                    completion(nil, nil, SecureEnclaveNSError.fromError(error))
                }
            }
        }
    }

    @objc public func hasKey(accountName: String, completion: @escaping (Bool, NSError?) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else {
                completion(false, SecureEnclaveNSError.fromError(NSError(domain: "SecureEnclaveP256", code: -1, userInfo: nil)))
                return
            }
            
            let existingKey: SecureEnclave.P256.Signing.PrivateKey? = try? self.store.readKey(account: accountName)
            DispatchQueue.main.async {
                completion(existingKey != nil, nil)
            }
        }
    }

    // MARK: - Private Helpers

    private func createContext(usage: String?, duration: TimeInterval) -> LAContext {
        let context = LAContext()
        context.touchIDAuthenticationAllowableReuseDuration = duration
        context.localizedReason = usage ?? "Authenticate to use your key"
        return context
    }

    // TimeInterval = 3 can still be dangerous. should test if 1~2 works.
    private func getSigningPrivkeyWithContext(accountName: String, usage: String?, duration: TimeInterval = 3) throws -> SecureEnclave.P256.Signing.PrivateKey {
        let readSigningPrivkey: SecureEnclave.P256.Signing.PrivateKey? = try self.store.readKey(account: accountName)
        
        guard let signingPrivkey = readSigningPrivkey else {
            throw SecureEnclaveNSError.keyNotFound(alias: accountName)
        }

        let context = createContext(usage: usage, duration: duration)
        let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: signingPrivkey.dataRepresentation, authenticationContext: context)
        return key
    }

    private func createSigningPrivkey(accountName: String) throws {
        var accessError: Unmanaged<CFError>?

        #if targetEnvironment(simulator)
        NSLog("[SecureEnclaveP256] Simulator detected, skipping biometric auth")
        // in simulator, we don't have biometric auth, so we use privateKeyUsage
        let flags: SecAccessControlCreateFlags = [.privateKeyUsage]
        #else
        // let flags: SecAccessControlCreateFlags = [.privateKeyUsage, .userPresence] // this causes double-prompt
        let flags: SecAccessControlCreateFlags = [.privateKeyUsage, .biometryAny]
        #endif

        let accessControl = SecAccessControlCreateWithFlags(
            kCFAllocatorDefault,
            kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            flags,
            &accessError
        )!

        if let error = accessError {
            throw error.takeRetainedValue() as Error
        }
        
        NSLog("[SecureEnclaveP256] Creating SE key with biometric auth")
        let signingPrivkey = try SecureEnclave.P256.Signing.PrivateKey(accessControl: accessControl)
        // try self.store.storeKey(signingPrivkey, account: accountName, requireUserPresence: true) // this causes double-prompt
        try self.store.storeKey(signingPrivkey, account: accountName, requireUserPresence: false)
    }

    private func normalizeSignature(_ signature: P256.Signing.ECDSASignature) -> (r: Data, s: Data) {
        let rawSig = signature.rawRepresentation
        let r = rawSig.prefix(32)
        var sData = rawSig.suffix(32)
        
        let s = BigUInt(data: Data(sData))
        let halfOrder = P256_ORDER.dividedBy2()
        
        if s > halfOrder {
            let normalizedS = P256_ORDER - s
            sData = normalizedS.toData()
            while sData.count < 32 {
                sData.insert(0, at: 0)
            }
        }
        
        return (Data(r), Data(sData))
    }
}

