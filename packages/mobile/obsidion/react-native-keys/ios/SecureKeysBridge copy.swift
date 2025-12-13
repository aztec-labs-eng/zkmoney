// //
// //  SecureKeysBridge.swift
// //  react-native-keys
// //
// //  Secure Keys: P256 key management, signing, and master secret storage for React Native
// //  Bridge class callable from Objective-C++ JSI layer
// //

// import CryptoKit
// import LocalAuthentication
// import Foundation

// // MARK: - Data Extensions

// extension Data {
//     struct HexEncodingOptions: OptionSet {
//         let rawValue: Int
//         static let upperCase = HexEncodingOptions(rawValue: 1 << 0)
//     }

//     func hexEncodedString(options: HexEncodingOptions = []) -> String {
//         let format = options.contains(.upperCase) ? "%02hhX" : "%02hhx"
//         return self.map { String(format: format, $0) }.joined()
//     }
    
//     init?(fromHexEncodedString string: String) {
//         func decodeNibble(u: UInt8) -> UInt8? {
//             switch(u) {
//             case 0x30 ... 0x39:
//                 return u - 0x30
//             case 0x41 ... 0x46:
//                 return u - 0x41 + 10
//             case 0x61 ... 0x66:
//                 return u - 0x61 + 10
//             default:
//                 return nil
//             }
//         }

//         self.init(capacity: string.utf8.count/2)
        
//         var iter = string.utf8.makeIterator()
//         while let c1 = iter.next() {
//             guard
//                 let val1 = decodeNibble(u: c1),
//                 let c2 = iter.next(),
//                 let val2 = decodeNibble(u: c2)
//             else { return nil }
//             self.append(val1 << 4 + val2)
//         }
//     }
// }

// // MARK: - BigUInt for Signature Normalization

// /// P256 curve order for signature normalization
// private let P256_ORDER = BigUInt("FFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551", radix: 16)!

// /// Simple BigUInt for signature normalization (low-S form)
// struct BigUInt: Comparable {
//     private var bytes: [UInt8]
    
//     init?(_ hex: String, radix: Int) {
//         guard radix == 16 else { return nil }
//         var cleanHex = hex
//         if cleanHex.count % 2 != 0 {
//             cleanHex = "0" + cleanHex
//         }
//         guard let data = Data(fromHexEncodedString: cleanHex) else { return nil }
//         self.bytes = Array(data)
//     }
    
//     init(data: Data) {
//         self.bytes = Array(data)
//     }
    
//     func toData() -> Data {
//         return Data(bytes)
//     }
    
//     static func < (lhs: BigUInt, rhs: BigUInt) -> Bool {
//         let lhsBytes = lhs.bytes
//         let rhsBytes = rhs.bytes
        
//         let maxLen = max(lhsBytes.count, rhsBytes.count)
//         let lhsPadded = Array(repeating: UInt8(0), count: maxLen - lhsBytes.count) + lhsBytes
//         let rhsPadded = Array(repeating: UInt8(0), count: maxLen - rhsBytes.count) + rhsBytes
        
//         for i in 0..<maxLen {
//             if lhsPadded[i] < rhsPadded[i] { return true }
//             if lhsPadded[i] > rhsPadded[i] { return false }
//         }
//         return false
//     }
    
//     static func - (lhs: BigUInt, rhs: BigUInt) -> BigUInt {
//         var result = [UInt8]()
//         let maxLen = max(lhs.bytes.count, rhs.bytes.count)
//         let lhsPadded = Array(repeating: UInt8(0), count: maxLen - lhs.bytes.count) + lhs.bytes
//         let rhsPadded = Array(repeating: UInt8(0), count: maxLen - rhs.bytes.count) + rhs.bytes
        
//         var borrow: Int = 0
//         for i in (0..<maxLen).reversed() {
//             var diff = Int(lhsPadded[i]) - Int(rhsPadded[i]) - borrow
//             if diff < 0 {
//                 diff += 256
//                 borrow = 1
//             } else {
//                 borrow = 0
//             }
//             result.insert(UInt8(diff), at: 0)
//         }
        
//         while result.count > 1 && result[0] == 0 {
//             result.removeFirst()
//         }
        
//         return BigUInt(data: Data(result))
//     }
    
//     func dividedBy2() -> BigUInt {
//         var result = [UInt8]()
//         var carry: UInt8 = 0
        
//         for byte in bytes {
//             let current = UInt16(carry) << 8 | UInt16(byte)
//             result.append(UInt8(current / 2))
//             carry = UInt8(current % 2)
//         }
        
//         while result.count > 1 && result[0] == 0 {
//             result.removeFirst()
//         }
        
//         return BigUInt(data: Data(result))
//     }
// }

// // MARK: - Error Types

// @objc public enum SecureKeysErrorCode: Int {
//     case keyNotFound = 1
//     case invalidHexMessage = 2
//     case unknown = 99
// }

// @objc public class SecureKeysNSError: NSObject {
//     @objc public static func keyNotFound(alias: String) -> NSError {
//         return NSError(
//             domain: "SecureKeys",
//             code: SecureKeysErrorCode.keyNotFound.rawValue,
//             userInfo: [NSLocalizedDescriptionKey: "No key found for alias: \(alias)"]
//         )
//     }
    
//     @objc public static func invalidHexMessage() -> NSError {
//         return NSError(
//             domain: "SecureKeys",
//             code: SecureKeysErrorCode.invalidHexMessage.rawValue,
//             userInfo: [NSLocalizedDescriptionKey: "Invalid hex string for message"]
//         )
//     }
    
//     @objc public static func fromError(_ error: Error) -> NSError {
//         if let nsError = error as? NSError {
//             return nsError
//         }
//         return NSError(
//             domain: "SecureKeys",
//             code: SecureKeysErrorCode.unknown.rawValue,
//             userInfo: [NSLocalizedDescriptionKey: error.localizedDescription]
//         )
//     }
// }

// // MARK: - Bridge Class

// @objc public class SecureKeysBridge: NSObject {
//     private let store = GenericPasswordStore()
    
//     // MARK: - Constants for Master Secret Key (MSK) storage
    
//     // Single global MSK entry, synced via iCloud Keychain
//     private let mskService = "obsidion.aztec"
//     private let mskAccount = "aztec_master_secret"

//     // MARK: - Public Methods (callable from ObjC++)

//     @objc public func createKeyPair(accountName: String, completion: @escaping (String?, NSError?) -> Void) {
//         NSLog("[SecureKeys] 🔍 createKeyPair called")
//         DispatchQueue.global(qos: .userInitiated).async { [weak self] in
//             guard let self = self else {
//                 completion(nil, SecureKeysNSError.fromError(NSError(domain: "SecureKeys", code: -1, userInfo: nil)))
//                 return
//             }
            
//             do {
//                 NSLog("[SecureKeys] createKeyPair called for account: \(accountName)")
                
//                 // Check if key already exists
//                 if let existingKey: SecureEnclave.P256.Signing.PrivateKey = try? self.store.readKey(account: accountName) {
//                     NSLog("[SecureKeys] Existing key found")
//                     let publicKey = existingKey.publicKey.derRepresentation.hexEncodedString()
//                     DispatchQueue.main.async {
//                         completion(publicKey, nil)
//                     }
//                     return
//                 }
                
//                 NSLog("[SecureKeys] Creating new key pair...")
//                 try self.createSigningPrivkey(accountName: accountName)
                
//                 NSLog("[SecureKeys] Reading back key (will prompt for biometric)...")
//                 let signingPrivkey = try self.getSigningPrivkeyWithContext(accountName: accountName, usage: "Authenticate to create your key")
//                 let publicKey = signingPrivkey.publicKey.derRepresentation.hexEncodedString()
                
//                 NSLog("[SecureKeys] ✅ Key created successfully")
//                 DispatchQueue.main.async {
//                     completion(publicKey, nil)
//                 }
//             } catch {
//                 NSLog("[SecureKeys] ❌ Error creating key: \(error.localizedDescription)")
//                 DispatchQueue.main.async {
//                     completion(nil, SecureKeysNSError.fromError(error))
//                 }
//             }
//         }
//     }

//     @objc public func fetchPublicKey(accountName: String, completion: @escaping (String?, NSError?) -> Void) {
//         NSLog("[SecureKeys] 🔍 fetchPublicKey called")
//         DispatchQueue.global(qos: .userInitiated).async { [weak self] in
//             guard let self = self else {
//                 completion(nil, SecureKeysNSError.fromError(NSError(domain: "SecureKeys", code: -1, userInfo: nil)))
//                 return
//             }
            
//             do {
//                 guard let signingPrivkey: SecureEnclave.P256.Signing.PrivateKey = try self.store.readKey(account: accountName) else {
//                     DispatchQueue.main.async {
//                         completion(nil, SecureKeysNSError.keyNotFound(alias: accountName))
//                     }
//                     return
//                 }
//                 let publicKey = signingPrivkey.publicKey.derRepresentation.hexEncodedString()
                
//                 DispatchQueue.main.async {
//                     completion(publicKey, nil)
//                 }
//             } catch {
//                 DispatchQueue.main.async {
//                     completion(nil, SecureKeysNSError.fromError(error))
//                 }
//             }
//         }
//     }

//     @objc public func deleteKeyPair(accountName: String, completion: @escaping (Bool, NSError?) -> Void) {
//         NSLog("[SecureKeys] 🔍 deleteKeyPair called")
//         DispatchQueue.global(qos: .userInitiated).async { [weak self] in
//             guard let self = self else {
//                 completion(false, SecureKeysNSError.fromError(NSError(domain: "SecureKeys", code: -1, userInfo: nil)))
//                 return
//             }
            
//             do {
//                 // Debug: Check if key exists before deletion
//                 let existsBefore: SecureEnclave.P256.Signing.PrivateKey? = try? self.store.readKey(account: accountName)
//                 NSLog("[SecureKeys] deleteKeyPair called for account: \(accountName)")
//                 NSLog("[SecureKeys] Key exists BEFORE deletion: \(existsBefore != nil)")
                
//                 try self.store.deleteKey(account: accountName)
//                 NSLog("[SecureKeys] deleteKey() completed without error")
                
//                 // Debug: Verify key no longer exists after deletion
//                 let existsAfter: SecureEnclave.P256.Signing.PrivateKey? = try? self.store.readKey(account: accountName)
//                 NSLog("[SecureKeys] Key exists AFTER deletion: \(existsAfter != nil)")
                
//                 if existsBefore != nil && existsAfter == nil {
//                     NSLog("[SecureKeys] ✅ Key successfully deleted for account: \(accountName)")
//                 } else if existsBefore == nil {
//                     NSLog("[SecureKeys] ⚠️ No key existed to delete for account: \(accountName)")
//                 } else {
//                     NSLog("[SecureKeys] ❌ Key still exists after deletion attempt for account: \(accountName)")
//                 }
                
//                 DispatchQueue.main.async {
//                     completion(true, nil)
//                 }
//             } catch {
//                 NSLog("[SecureKeys] ❌ Error deleting key for account \(accountName): \(error.localizedDescription)")
//                 DispatchQueue.main.async {
//                     completion(false, SecureKeysNSError.fromError(error))
//                 }
//             }
//         }
//     }

//     @objc public func sign(accountName: String, hexMessage: String, completion: @escaping (String?, String?, NSError?) -> Void) {
//         NSLog("[SecureKeys] 🔍 sign called")
//         DispatchQueue.global(qos: .userInitiated).async { [weak self] in
//             guard let self = self else {
//                 completion(nil, nil, SecureKeysNSError.fromError(NSError(domain: "SecureKeys", code: -1, userInfo: nil)))
//                 return
//             }
            
//             do {
//                 guard let message = Data(fromHexEncodedString: hexMessage) else {
//                     DispatchQueue.main.async {
//                         completion(nil, nil, SecureKeysNSError.invalidHexMessage())
//                     }
//                     return
//                 }

//                 NSLog("[SecureKeys] Signing with SE key for \(accountName)")
//                 // this "key" is not the private key. Private key never leaves the secure enclave.
//                 let key = try self.getSigningPrivkeyWithContext(accountName: accountName, usage: "Authenticate to sign")
//                 let signature = try key.signature(for: message)
                
//                 // Normalize to low-S form
//                 let (r, s) = self.normalizeSignature(signature)
                
//                 DispatchQueue.main.async {
//                     completion(r.hexEncodedString(), s.hexEncodedString(), nil)
//                 }
//             } catch {
//                 DispatchQueue.main.async {
//                     completion(nil, nil, SecureKeysNSError.fromError(error))
//                 }
//             }
//         }
//     }

//     @objc public func hasKey(accountName: String, completion: @escaping (Bool, NSError?) -> Void) {
//         NSLog("[SecureKeys] 🔍 hasKey called")
//         DispatchQueue.global(qos: .userInitiated).async { [weak self] in
//             guard let self = self else {
//                 completion(false, SecureKeysNSError.fromError(NSError(domain: "SecureKeys", code: -1, userInfo: nil)))
//                 return
//             }
            
//             let existingKey: SecureEnclave.P256.Signing.PrivateKey? = try? self.store.readKey(account: accountName)
//             DispatchQueue.main.async {
//                 completion(existingKey != nil, nil)
//             }
//         }
//     }
    
//     // MARK: - Master Secret Key (MSK) APIs (callable from ObjC++)
//     //
//     // The MSK is stored as a generic password item in the Keychain and
//     // synced via iCloud Keychain. Access is gated by biometrics on device,
//     // but on simulator we skip biometric requirements since there is no
//     // real Secure Enclave / Face ID.
    
//     /// Store MSK as UTF-8 data (caller passes hex string or any opaque string representation)
//     @objc public func storeMasterSecret(value: String, completion: @escaping (Bool, NSError?) -> Void) {
//         NSLog("[SecureKeys] 🔍 storeMasterSecret called")
//         DispatchQueue.global(qos: .userInitiated).async { [weak self] in
//             guard let self = self else {
//                 completion(false, SecureKeysNSError.fromError(NSError(domain: "SecureKeys", code: -1, userInfo: nil)))
//                 return
//             }
            
//             do {
//                 let data = value.data(using: .utf8) ?? Data()
//                 try self.storeMasterSecretData(data)
//                 DispatchQueue.main.async {
//                     completion(true, nil)
//                 }
//             } catch {
//                 DispatchQueue.main.async {
//                     completion(false, SecureKeysNSError.fromError(error))
//                 }
//             }
//         }
//     }
    
//     /// Load MSK as UTF-8 string
//     @objc public func loadMasterSecret(completion: @escaping (String?, NSError?) -> Void) {
//         NSLog("[SecureKeys] 🔍 loadMasterSecret called")
//         DispatchQueue.global(qos: .userInitiated).async { [weak self] in
//             guard let self = self else {
//                 completion(nil, SecureKeysNSError.fromError(NSError(domain: "SecureKeys", code: -1, userInfo: nil)))
//                 return
//             }
            
//             do {
//                 guard let data = try self.loadMasterSecretData() else {
//                     DispatchQueue.main.async {
//                         completion(nil, nil)
//                     }
//                     return
//                 }
//                 let value = String(data: data, encoding: .utf8)
//                 DispatchQueue.main.async {
//                     completion(value, nil)
//                 }
//             } catch {
//                 DispatchQueue.main.async {
//                     completion(nil, SecureKeysNSError.fromError(error))
//                 }
//             }
//         }
//     }
    
//     /// Check if MSK exists
//     @objc public func masterSecretExists(completion: @escaping (Bool, NSError?) -> Void) {
//         NSLog("[SecureKeys] 🔍 masterSecretExists called")
//         DispatchQueue.global(qos: .userInitiated).async { [weak self] in
//             guard let self = self else {
//                 completion(false, SecureKeysNSError.fromError(NSError(domain: "SecureKeys", code: -1, userInfo: nil)))
//                 return
//             }
            
//             do {
//                 let exists = try self.masterSecretExistsInternal()
//                 DispatchQueue.main.async {
//                     completion(exists, nil)
//                 }
//             } catch {
//                 DispatchQueue.main.async {
//                     completion(false, SecureKeysNSError.fromError(error))
//                 }
//             }
//         }
//     }
    
//     /// Delete MSK
//     @objc public func deleteMasterSecret(completion: @escaping (Bool, NSError?) -> Void) {
//         DispatchQueue.global(qos: .userInitiated).async { [weak self] in
//             guard let self = self else {
//                 completion(false, SecureKeysNSError.fromError(NSError(domain: "SecureKeys", code: -1, userInfo: nil)))
//                 return
//             }
            
//             do {
//                 // Debug: Check if master secret exists before deletion
//                 let existsBefore = try self.masterSecretExistsInternal()
//                 NSLog("[SecureKeys] deleteMasterSecret called")
//                 NSLog("[SecureKeys] Master secret exists BEFORE deletion: \(existsBefore)")
                
//                 try self.deleteMasterSecretInternal()
//                 NSLog("[SecureKeys] deleteMasterSecretInternal() completed without error")
                
//                 // Debug: Verify master secret no longer exists after deletion
//                 let existsAfter = try self.masterSecretExistsInternal()
//                 NSLog("[SecureKeys] Master secret exists AFTER deletion: \(existsAfter)")
                
//                 if existsBefore && !existsAfter {
//                     NSLog("[SecureKeys] ✅ Master secret successfully deleted")
//                 } else if !existsBefore {
//                     NSLog("[SecureKeys] ⚠️ No master secret existed to delete")
//                 } else {
//                     NSLog("[SecureKeys] ❌ Master secret still exists after deletion attempt")
//                 }
                
//                 DispatchQueue.main.async {
//                     completion(true, nil)
//                 }
//             } catch {
//                 NSLog("[SecureKeys] ❌ Error deleting master secret: \(error.localizedDescription)")
//                 DispatchQueue.main.async {
//                     completion(false, SecureKeysNSError.fromError(error))
//                 }
//             }
//         }
//     }

//     // MARK: - Private Helpers

//     private func createContext(usage: String?, duration: TimeInterval) -> LAContext {
//         NSLog("[SecureKeys] 🔍 createContext called")
//         let context = LAContext()
//         context.touchIDAuthenticationAllowableReuseDuration = duration
//         context.localizedReason = usage ?? "Authenticate to use your key"
//         return context
//     }

//     // TimeInterval = 3 can still be dangerous. should test if 1~2 works.
//     private func getSigningPrivkeyWithContext(accountName: String, usage: String?, duration: TimeInterval = 3) throws -> SecureEnclave.P256.Signing.PrivateKey {
//         NSLog("[SecureKeys] 🔍 getSigningPrivkeyWithContext called")
//         let readSigningPrivkey: SecureEnclave.P256.Signing.PrivateKey? = try self.store.readKey(account: accountName)
        
//         guard let signingPrivkey = readSigningPrivkey else {
//             throw SecureKeysNSError.keyNotFound(alias: accountName)
//         }

//         let context = createContext(usage: usage, duration: duration)
//         let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: signingPrivkey.dataRepresentation, authenticationContext: context)
//         return key
//     }

//     private func createSigningPrivkey(accountName: String) throws {
//         NSLog("[SecureKeys] 🔍 createSigningPrivkey called")
//         var accessError: Unmanaged<CFError>?

//         #if targetEnvironment(simulator)
//         NSLog("[SecureKeys] Simulator detected, skipping biometric auth")
//         // in simulator, we don't have biometric auth, so we use privateKeyUsage
//         let flags: SecAccessControlCreateFlags = [.privateKeyUsage]
//         #else
//         // let flags: SecAccessControlCreateFlags = [.privateKeyUsage, .userPresence] // this causes double-prompt
//         let flags: SecAccessControlCreateFlags = [.privateKeyUsage, .biometryAny]
//         #endif

//         let accessControl = SecAccessControlCreateWithFlags(
//             kCFAllocatorDefault,
//             kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
//             flags,
//             &accessError
//         )!

//         if let error = accessError {
//             throw error.takeRetainedValue() as Error
//         }
        
//         NSLog("[SecureKeys] Creating SE key with biometric auth")
//         let signingPrivkey = try SecureEnclave.P256.Signing.PrivateKey(accessControl: accessControl)
//         // try self.store.storeKey(signingPrivkey, account: accountName, requireUserPresence: true) // this causes double-prompt
//         try self.store.storeKey(signingPrivkey, account: accountName, requireUserPresence: false)
//     }

//     private func normalizeSignature(_ signature: P256.Signing.ECDSASignature) -> (r: Data, s: Data) {
//         NSLog("[SecureKeys] 🔍 normalizeSignature called")
//         let rawSig = signature.rawRepresentation
//         let r = rawSig.prefix(32)
//         var sData = rawSig.suffix(32)
        
//         let s = BigUInt(data: Data(sData))
//         let halfOrder = P256_ORDER.dividedBy2()
        
//         if s > halfOrder {
//             let normalizedS = P256_ORDER - s
//             sData = normalizedS.toData()
//             while sData.count < 32 {
//                 sData.insert(0, at: 0)
//             }
//         }
        
//         return (Data(r), Data(sData))
//     }
    
//     // MARK: - Private helpers for MSK storage
    
//     private func masterSecretQueryBase() -> [String: Any] {
//         NSLog("[SecureKeys] 🔍 masterSecretQueryBase called")
//         return [
//             kSecClass as String: kSecClassGenericPassword,
//             kSecAttrService as String: mskService,
//             kSecAttrAccount as String: mskAccount,
//             // For writes: kCFBooleanTrue; for reads we’ll override to kSecAttrSynchronizableAny
//             kSecAttrSynchronizable as String: kCFBooleanTrue
//         ]
//     }
    
//     private func makeMskAccessControl() throws -> SecAccessControl {
//         NSLog("[SecureKeys] 🔍 makeMskAccessControl called")
//         var accessError: Unmanaged<CFError>?
        
//         #if targetEnvironment(simulator)
//         // Simulator has no real biometric / Secure Enclave; skip biometric flags
//         let flags: SecAccessControlCreateFlags = []
//         #else
//         // Require biometrics for MSK access on real devices
//         let flags: SecAccessControlCreateFlags = [.biometryAny]
//         #endif
        
//         let accessControl = SecAccessControlCreateWithFlags(
//             kCFAllocatorDefault,
//             kSecAttrAccessibleWhenUnlocked,
//             flags,
//             &accessError
//         )
        
//         if let error = accessError {
//             throw error.takeRetainedValue() as Error
//         }
        
//         return accessControl!
//     }
    
//     /// Store MSK data in Keychain (overwrites any existing value)
//     private func storeMasterSecretData(_ data: Data) throws {
//         NSLog("[SecureKeys] 🔍 storeMasterSecretData called")
//         // Delete any existing item first
//         try deleteMasterSecretInternal()
        
//         let accessControl = try makeMskAccessControl()
        
//         // var query = masterSecretQueryBase()
//         // query[kSecAttrAccessControl as String] = accessControl
//         // query[kSecValueData as String] = data
        
//         // let status = SecItemAdd(query as CFDictionary, nil)
//         // NSLog("[SecureKeys] storeMasterSecretData status: \(status) (\(status.message))")
//         // guard status == errSecSuccess else {
//         //     throw KeyStoreError("Unable to store master secret: \(status.message)")
//         // }
        
//         // First attempt: synchronizable (iCloud Keychain)
//         var syncQuery = masterSecretQueryBase(synchronizable: true)
//         syncQuery[kSecAttrAccessControl as String] = accessControl
//         syncQuery[kSecValueData as String] = data
        
//         var status = SecItemAdd(syncQuery as CFDictionary, nil)
//         NSLog("[SecureKeys] storeMasterSecretData (sync) status: \(status) (\(status.message))")
    
//         if status == errSecNotAvailable {
//            // iCloud Keychain not available – fallback to local (non-synced) keychain
//            NSLog("[SecureKeys] iCloud Keychain not available, falling back to local-only MSK")
//            var localQuery = masterSecretQueryBase(synchronizable: false)
//            localQuery[kSecAttrAccessControl as String] = accessControl
//            localQuery[kSecValueData as String] = data
        
//            status = SecItemAdd(localQuery as CFDictionary, nil)
//            NSLog("[SecureKeys] storeMasterSecretData (local-only) status: \(status) (\(status.message))")
//         }
    
//         guard status == errSecSuccess else {
//             throw KeyStoreError("Unable to store master secret: \(status.message)")
//         }
//     }
    
//     // /// Load MSK data from Keychain, prompting for biometrics on real device
//     // private func loadMasterSecretData() throws -> Data? {
//     //     NSLog("[SecureKeys] 🔍 loadMasterSecretData called")
        
//     //     var query = masterSecretQueryBase()
//     //     query[kSecReturnData as String] = kCFBooleanTrue
//     //     query[kSecMatchLimit as String] = kSecMatchLimitOne
        
//     //     // No need to set kSecUseAuthenticationContext - the item's kSecAttrAccessControl
//     //     // will automatically trigger biometric prompt when needed
        
//     //     NSLog("[SecureKeys] 🔐 About to call SecItemCopyMatching (Face ID prompt may occur here)...")
//     //     var item: CFTypeRef?
//     //     // let status = SecItemCopyMatching(query as CFDictionary, &item)
//     //     // let context = LAContext()
//     //     // query[kSecUseAuthenticationContext as String] = context
        

//     //     let ctx = createContext(
//     //         usage: "Authenticate to load master secret",
//     //         duration: 3
//     //     )
            
//     //     query[kSecUseAuthenticationContext as String] = ctx

//     //     let status = SecItemCopyMatching(query as CFDictionary, &item)



//     //     NSLog("[SecureKeys] ✅ SecItemCopyMatching completed with status: \(status) (\(status.message))")
        
//     //     switch status {
//     //     case errSecSuccess:
//     //         NSLog("[SecureKeys] 📦 Successfully retrieved master secret data")
//     //         guard let data = item as? Data else {
//     //             NSLog("[SecureKeys] ⚠️ Retrieved item is not Data type")
//     //             return nil
//     //         }
//     //         return data
//     //     case errSecItemNotFound:
//     //         NSLog("[SecureKeys] ℹ️ Master secret not found in Keychain")
//     //         return nil
//     //     default:
//     //         NSLog("[SecureKeys] ❌ Error loading master secret: \(status.message)")
//     //         throw KeyStoreError("Unable to load master secret: \(status.message)")
//     //     }
//     // }

// /// Load MSK data from Keychain, prompting for biometrics on real device
// private func loadMasterSecretData() throws -> Data? {
//     NSLog("[SecureKeys] 🔍 loadMasterSecretData called")
    
//     let ctx = createContext(
//         usage: "Authenticate to load master secret",
//         duration: 3
//     )
    
//     // First try: look for synchronizable OR local item
//     var query = masterSecretQueryBase(synchronizable: mskUsesICloudKeychain)
//     query[kSecReturnData as String] = kCFBooleanTrue
//     query[kSecMatchLimit as String] = kSecMatchLimitOne
//     query[kSecUseAuthenticationContext as String] = ctx
    
//     // For reads, we want both sync + non-sync items if they exist
//     if mskUsesICloudKeychain {
//         query[kSecAttrSynchronizable as String] = kSecAttrSynchronizableAny
//     }
    
//     var item: CFTypeRef?
//     var status = SecItemCopyMatching(query as CFDictionary, &item)
    
//     if status == errSecNotAvailable && mskUsesICloudKeychain {
//         // iCloud keychain disabled – retry without synchronizable
//         NSLog("[SecureKeys] loadMasterSecretData: iCloud not available, retrying local-only")
//         var localQuery = masterSecretQueryBase(synchronizable: false)
//         localQuery[kSecReturnData as String] = kCFBooleanTrue
//         localQuery[kSecMatchLimit as String] = kSecMatchLimitOne
//         localQuery[kSecUseAuthenticationContext as String] = ctx
        
//         status = SecItemCopyMatching(localQuery as CFDictionary, &item)
//     }
    
//     NSLog("[SecureKeys] ✅ SecItemCopyMatching completed with status: \(status) (\(status.message))")
    
//     switch status {
//     case errSecSuccess:
//         guard let data = item as? Data else {
//             NSLog("[SecureKeys] ⚠️ Retrieved item is not Data type")
//             return nil
//         }
//         return data
//     case errSecItemNotFound:
//         NSLog("[SecureKeys] ℹ️ Master secret not found in Keychain")
//         return nil
//     default:
//         NSLog("[SecureKeys] ❌ Error loading master secret: \(status.message)")
//         throw KeyStoreError("Unable to load master secret: \(status.message)")
//     }
// }
    
//     // private func masterSecretExistsInternal() throws -> Bool {
//     //     var query = masterSecretQueryBase()
//     //     query[kSecReturnData as String] = kCFBooleanFalse
//     //     query[kSecMatchLimit as String] = kSecMatchLimitOne
        
//     //     let status = SecItemCopyMatching(query as CFDictionary, nil)
//     //     switch status {
//     //     case errSecSuccess:
//     //         return true
//     //     case errSecItemNotFound:
//     //         return false
//     //     default:
//     //         throw KeyStoreError("Unable to check master secret: \(status.message)")
//     //     }
//     // }
// //     private func masterSecretExistsInternal() throws -> Bool {
// //     NSLog("[SecureKeys] 🔍 masterSecretExistsInternal called")
// //     let ctx = createContext(usage: "Authenticate to check master secret", duration: 3)

// //     var query = masterSecretQueryBase()
// //     query[kSecReturnData as String] = kCFBooleanFalse
// //     query[kSecMatchLimit as String] = kSecMatchLimitOne
// //     query[kSecUseAuthenticationContext as String] = ctx

// //     let status = SecItemCopyMatching(query as CFDictionary, nil)
// //     switch status {
// //     case errSecSuccess:
// //         return true
// //     case errSecItemNotFound:
// //         return false
// //     default:
// //         throw KeyStoreError("Unable to check master secret: \(status.message)")
// //     }
// // }

// private func masterSecretExistsInternal() throws -> Bool {
//     NSLog("[SecureKeys] 🔍 masterSecretExistsInternal called")
//     let ctx = createContext(usage: "Authenticate to check master secret", duration: 3)
    
//     var query = masterSecretQueryBase(synchronizable: mskUsesICloudKeychain)
//     query[kSecReturnData as String] = kCFBooleanFalse
//     query[kSecMatchLimit as String] = kSecMatchLimitOne
//     query[kSecUseAuthenticationContext as String] = ctx
    
//     if mskUsesICloudKeychain {
//         query[kSecAttrSynchronizable as String] = kSecAttrSynchronizableAny
//     }
    
//     var status = SecItemCopyMatching(query as CFDictionary, nil)
    
//     if status == errSecNotAvailable && mskUsesICloudKeychain {
//         NSLog("[SecureKeys] masterSecretExistsInternal: iCloud not available, retrying local-only")
//         var localQuery = masterSecretQueryBase(synchronizable: false)
//         localQuery[kSecReturnData as String] = kCFBooleanFalse
//         localQuery[kSecMatchLimit as String] = kSecMatchLimitOne
//         localQuery[kSecUseAuthenticationContext as String] = ctx
        
//         status = SecItemCopyMatching(localQuery as CFDictionary, nil)
//     }
    
//     switch status {
//     case errSecSuccess:
//         return true
//     case errSecItemNotFound:
//         return false
//     default:
//         throw KeyStoreError("Unable to check master secret: \(status.message)")
//     }
// }
    
//     // private func deleteMasterSecretInternal() throws {
//     //     let query = masterSecretQueryBase()
//     //     let status = SecItemDelete(query as CFDictionary)
//     //     NSLog("[SecureKeys] SecItemDelete status for master secret: \(status) (\(status.message))")
//     //     switch status {
//     //     case errSecSuccess:
//     //         NSLog("[SecureKeys] Master secret item deleted from Keychain (errSecSuccess)")
//     //         return
//     //     case errSecItemNotFound:
//     //         NSLog("[SecureKeys] Master secret item not found in Keychain (errSecItemNotFound)")
//     //         return
//     //     default:
//     //         throw KeyStoreError("Unable to delete master secret: \(status.message)")
//     //     }
//     // }
//     private func deleteMasterSecretInternal() throws {
//     NSLog("[SecureKeys] 🔍 deleteMasterSecretInternal called")
    
//     // Try delete both sync + non-sync items
//     var query = masterSecretQueryBase(synchronizable: mskUsesICloudKeychain)
//     if mskUsesICloudKeychain {
//         query[kSecAttrSynchronizable as String] = kSecAttrSynchronizableAny
//     }
    
//     var status = SecItemDelete(query as CFDictionary)
//     NSLog("[SecureKeys] SecItemDelete (sync/any) status for master secret: \(status) (\(status.message))")
    
//     if status == errSecNotAvailable && mskUsesICloudKeychain {
//         // iCloud not available, maybe item exists only as local
//         NSLog("[SecureKeys] deleteMasterSecretInternal: iCloud not available, retrying local-only")
//         let localQuery = masterSecretQueryBase(synchronizable: false)
//         status = SecItemDelete(localQuery as CFDictionary)
//         NSLog("[SecureKeys] SecItemDelete (local-only) status for master secret: \(status) (\(status.message))")
//     }
    
//     switch status {
//     case errSecSuccess, errSecItemNotFound:
//         return
//     default:
//         throw KeyStoreError("Unable to delete master secret: \(status.message)")
//     }
// }
// }


