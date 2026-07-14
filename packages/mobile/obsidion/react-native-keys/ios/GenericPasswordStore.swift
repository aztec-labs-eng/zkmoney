//
//  GenericPasswordStore.swift
//  react-native-keys
//
//  Methods for storing generic password convertible items in the keychain.
//  Based on Apple's CryptoKit sample code.
//

import Foundation
import CryptoKit
import Security

let KEYCHAIN_STORE_PREFIX = "com.obsidion.keys."

struct GenericPasswordStore {
    /// Stores a CryptoKit key in the keychain as a generic password.
    func storeKey<T: GenericPasswordConvertible>(_ key: T, account: String, requireUserPresence: Bool) throws {
        var accessError: Unmanaged<CFError>?
        let accessControl = SecAccessControlCreateWithFlags(
            kCFAllocatorDefault,
            kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            requireUserPresence ? [.userPresence] : [],
            &accessError
        )!

        if let error = accessError {
            throw error.takeRetainedValue() as Error
        }

        // Treat the key data as a generic password.
        let query = [kSecClass: kSecClassGenericPassword,
                     kSecAttrAccount: KEYCHAIN_STORE_PREFIX + account,
                     kSecAttrAccessControl: accessControl,
                     kSecUseDataProtectionKeychain: true,
                     kSecValueData: key.rawRepresentation] as [String: Any]
        
        // Add the key data.
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw KeyStoreError("Unable to store item: \(status.message)")
        }
    }
    
    /// Reads a CryptoKit key from the keychain as a generic password.
    func readKey<T: GenericPasswordConvertible>(account: String) throws -> T? {

        // Seek a generic password with the given account.
        let query = [kSecClass: kSecClassGenericPassword,
                     kSecAttrAccount: KEYCHAIN_STORE_PREFIX + account,
                     kSecUseDataProtectionKeychain: true,
                     kSecReturnData: true] as [String: Any]
        
        // Find and cast the result as data.
        var item: CFTypeRef?
        switch SecItemCopyMatching(query as CFDictionary, &item) {
        case errSecSuccess:
            guard let data = item as? Data else { return nil }
            return try T(rawRepresentation: data)  // Convert back to a key.
        case errSecItemNotFound: return nil
        case let status:
            throw KeyStoreError("Keychain read failed: \(status.message)")
        }
    }
    
    /// Removes any existing key with the given account.
    func deleteKey(account: String) throws {
        let query = [kSecClass: kSecClassGenericPassword,
                     kSecUseDataProtectionKeychain: true,
                     kSecAttrAccount: KEYCHAIN_STORE_PREFIX + account] as [String: Any]
        let status = SecItemDelete(query as CFDictionary)
        NSLog("[SecureKeys] SecItemDelete status for key '\(account)': \(status) (\(status.message))")
        switch status {
        case errSecSuccess:
            NSLog("[SecureKeys] Key item deleted from Keychain (errSecSuccess)")
        case errSecItemNotFound:
            NSLog("[SecureKeys] Key item not found in Keychain (errSecItemNotFound)")
        case let status:
            throw KeyStoreError("Unexpected deletion error: \(status.message)")
        }
    }
}

