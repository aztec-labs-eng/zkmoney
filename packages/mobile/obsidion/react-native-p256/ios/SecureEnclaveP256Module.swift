//
//  SecureEnclaveP256Module.swift
//  react-native-p256
//
//  Secure Enclave P256 key management and signing for React Native
//  Based on CryptoKit's SecureEnclave.P256.Signing.PrivateKey
//

import CryptoKit
import LocalAuthentication
import Foundation

extension String: Error {}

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
        
        // Pad to same length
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
        
        // Remove leading zeros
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
        
        // Remove leading zeros
        while result.count > 1 && result[0] == 0 {
            result.removeFirst()
        }
        
        return BigUInt(data: Data(result))
    }
}

@objc(SecureEnclaveP256Module)
class SecureEnclaveP256Module: NSObject {
    let store = GenericPasswordStore()

    private func createContext(usage: String?, duration: TimeInterval) -> LAContext {
        let context = LAContext()
        context.touchIDAuthenticationAllowableReuseDuration = duration
        context.localizedReason = usage ?? "Authenticate to use your key"
        return context
    }

    private func getSigningPrivkeyWithContext(accountName: String, usage: String?, duration: TimeInterval = 0) throws -> SecureEnclave.P256.Signing.PrivateKey {
        let readSigningPrivkey: SecureEnclave.P256.Signing.PrivateKey? = try self.store.readKey(account: accountName)
        
        guard let signingPrivkey = readSigningPrivkey else {
            throw "No key found for alias: \(accountName)"
        }

        let context = createContext(usage: usage, duration: duration)
        let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: signingPrivkey.dataRepresentation, authenticationContext: context)
        return key
    }

    private func createSigningPrivkey(accountName: String) throws {
        var accessError: Unmanaged<CFError>?
        let accessControl = SecAccessControlCreateWithFlags(
            kCFAllocatorDefault,
            kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            [.privateKeyUsage, .userPresence],
            &accessError
        )!

        if let error = accessError {
            throw error.takeRetainedValue() as Error
        }
        
        let signingPrivkey = try SecureEnclave.P256.Signing.PrivateKey(accessControl: accessControl)
        
        try self.store.storeKey(signingPrivkey, account: accountName, requireUserPresence: true)
    }

    /// Normalize signature to low-S form (required for secp256r1)
    private func normalizeSignature(_ signature: P256.Signing.ECDSASignature) -> (r: Data, s: Data) {
        let rawSig = signature.rawRepresentation
        let r = rawSig.prefix(32)
        var sData = rawSig.suffix(32)
        
        // Check if S > N/2, if so, compute S = N - S
        let s = BigUInt(data: Data(sData))
        let halfOrder = P256_ORDER.dividedBy2()
        
        if s > halfOrder {
            let normalizedS = P256_ORDER - s
            sData = normalizedS.toData()
            // Pad to 32 bytes if needed
            while sData.count < 32 {
                sData.insert(0, at: 0)
            }
        }
        
        return (Data(r), Data(sData))
    }

    @objc(fetchPublicKey:resolve:reject:)
    func fetchPublicKey(_ accountName: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
        do {
            let readSigningPrivkey: SecureEnclave.P256.Signing.PrivateKey? = try self.store.readKey(account: accountName)
            guard let signingPrivkey = readSigningPrivkey else {
                reject("NO_KEY_FOUND", "No key found for alias: \(accountName)", nil)
                return
            }
            resolve(["publicKey": signingPrivkey.publicKey.derRepresentation.hexEncodedString()])
        } catch {
            reject("PUBLIC_KEY_FETCH_ERROR", "Error fetching public key: \(error.localizedDescription)", error)
        }
    }

    @objc(createKeyPair:resolve:reject:)
    func createKeyPair(_ accountName: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
        do {
            // Check if key already exists
            let existingKey: SecureEnclave.P256.Signing.PrivateKey? = try? self.store.readKey(account: accountName)
            if existingKey != nil {
                // Key exists, just return the public key
                resolve(["publicKey": existingKey!.publicKey.derRepresentation.hexEncodedString()])
                return
            }
            
            try createSigningPrivkey(accountName: accountName)
            let signingPrivkey = try getSigningPrivkeyWithContext(accountName: accountName, usage: "Authenticate to create your key")
            resolve(["publicKey": signingPrivkey.publicKey.derRepresentation.hexEncodedString()])
        } catch {
            reject("KEYPAIR_CREATION_ERROR", "Error creating keypair: \(error.localizedDescription)", error)
        }
    }

    @objc(deleteKeyPair:resolve:reject:)
    func deleteKeyPair(_ accountName: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
        do {
            try self.store.deleteKey(account: accountName)
            resolve(true)
        } catch {
            reject("KEYPAIR_DELETION_ERROR", "Error deleting keypair: \(error.localizedDescription)", error)
        }
    }

    @objc(sign:hexMessage:resolve:reject:)
    func sign(_ accountName: String, hexMessage: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
        do {
            guard let message = Data(fromHexEncodedString: hexMessage) else {
                reject("INVALID_HEX_MESSAGE", "Invalid hex string for message", nil)
                return
            }

            let key = try getSigningPrivkeyWithContext(accountName: accountName, usage: "Authenticate to sign")
            let signature = try key.signature(for: message)
            
            // Normalize to low-S form
            let (r, s) = normalizeSignature(signature)
            
            resolve([
                "r": r.hexEncodedString(),
                "s": s.hexEncodedString()
            ])
        } catch {
            reject("SIGNING_ERROR", "Error signing message: \(error.localizedDescription)", error)
        }
    }

    @objc(hasKey:resolve:reject:)
    func hasKey(_ accountName: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
        do {
            let existingKey: SecureEnclave.P256.Signing.PrivateKey? = try self.store.readKey(account: accountName)
            resolve(existingKey != nil)
        } catch {
            resolve(false)
        }
    }
}

