## react-native-keys

`react-native-keys` is the native key management layer for the Obsidion mobile wallet. It exposes a
dual-key architecture to JavaScript / TypeScript via a JSI bridge:

- **Master Secret Key (MSK)**: an app-level secret stored in the iOS Keychain (generic password
  item).
- **Secure Enclave Signing Key**: a non-extractable P-256 signing key stored in the Secure Enclave
  and referenced via Keychain.

This library is implemented in Swift (`SecureKeysBridge`) and Objective-C++ (`SecureKeys.mm`), and
is consumed from TypeScript via an `ISecureKeysAPI` interface.

---

## Architecture Overview

### Two key systems

- **Master Secret Key (MSK)**
  - **Where it lives**: iOS **Keychain**, `kSecClassGenericPassword`, identified by
    `service = "obsidion.aztec"`, `account = "aztec_master_secret"`.
  - **Access control**: protected by a `SecAccessControl` created with:
    - **Simulator**: no biometric flags.
    - **Device**: `.biometryAny` and `kSecAttrAccessibleWhenUnlocked`.
  - **Extractability**: **extractable** as bytes/string after a successful biometric-gated read.
  - **Usage**: acts as the Aztec **master secret** (e.g. mapped to `Fr` in
    `EcdsaR256AuthenticatorService`).

- **Secure Enclave Signing Key**
  - **Where it lives**: hardware-backed **Secure Enclave**
    (`SecureEnclave.P256.Signing.PrivateKey`). A handle is stored in Keychain via
    `GenericPasswordStore`.
  - **Access control**: created with a `SecAccessControl` that uses:
    - **Simulator**: `.privateKeyUsage`.
    - **Device**: `.privateKeyUsage | .biometryAny` and
      `kSecAttrAccessibleWhenUnlockedThisDeviceOnly`.
  - **Extractability**: **non-extractable** – private key material never leaves the Secure Enclave.
    Only signatures and the public key are available.
  - **Usage**: used to produce **P-256 ECDSA-R** signatures for the EcdsaR256 authenticator.

These two systems are wired together by `EcdsaR256AuthenticatorService`:

- The **MSK** is stored and later re-loaded using the `storeMasterSecret` / `loadMasterSecret` APIs.
- The **Secure Enclave signing key** is created, checked, and used via `createKeyPair`, `hasKey`,
  `fetchPublicKey`, and `sign`.

---

## Public API (Swift bridge)

All of the following live on `SecureKeysBridge` and are exposed to JS/TS via the `ISecureKeysAPI`
interface.

### Secure Enclave signing key APIs

- **`createKeyPair(accountName: String)`**
  - **JS/TS usage**: called from `EcdsaR256AuthenticatorService.createAuthenticator` to provision a
    signing key.
  - **Behavior**:
    - Checks if a key already exists for `accountName` using
      `GenericPasswordStore.readKey(account:)`.
    - If it exists, returns the existing public key (no new key generation).
    - If it does **not** exist:
      - Calls `createSigningPrivkey(accountName:)` to generate a new
        `SecureEnclave.P256.Signing.PrivateKey` with a biometric access control policy.
      - Stores the key in Keychain via
        `store.storeKey(signingPrivkey, account: accountName, requireUserPresence: false)`.
      - Reads it back with `getSigningPrivkeyWithContext` (which uses an `LAContext`) to derive and
        return the public key.

- **`fetchPublicKey(accountName: String)`**
  - **JS/TS usage**: used during `recoverAuthenticator` to rebuild the authenticator when the Secure
    Enclave key already exists.
  - **Behavior**:
    - Reads the stored Secure Enclave key handle via `store.readKey(account:)`.
    - Returns `publicKey.derRepresentation` as a hex string.
  - **Security**: only the **public key** is exposed.

- **`deleteKeyPair(accountName: String)`**
  - **JS/TS usage**: used in reset flows to remove the signing key.
  - **Behavior**:
    - Optionally checks existence before and after deletion for logging.
    - Deletes the key via `store.deleteKey(account:)`.

- **`sign(accountName: String, hexMessage: String)`**
  - **JS/TS usage**: called by the ECDSA-R authenticator to sign Aztec payloads.
  - **Behavior**:
    - Decodes `hexMessage` into `Data`.
    - Calls `getSigningPrivkeyWithContext(accountName:usage:duration:)`:
      - Reads the stored key handle from `GenericPasswordStore`.
      - Builds an `LAContext` with a localized reason and short reuse duration.
      - Re-wraps the key as
        `SecureEnclave.P256.Signing.PrivateKey(dataRepresentation:authenticationContext:)`, which
        requires biometric auth on device.
    - Produces a signature with `key.signature(for: message)`.
    - Normalizes the signature to **low-S form** using a small `BigUInt` implementation and the
      P-256 curve order.
    - Returns `(r, s)` as hex strings.
  - **Security**: signing happens inside Secure Enclave; the private key is never exported.

- **`hasKey(accountName: String)`**
  - **JS/TS usage**: used to check whether a signing key already exists (e.g. during authenticator
    recovery).
  - **Behavior**:
    - Attempts `store.readKey(account:)` and returns a boolean.

### Master Secret Key (MSK) APIs

- **`storeMasterSecret(value: String)`**
  - **JS/TS usage**: called from `EcdsaR256AuthenticatorService.createAuthenticator` to persist the
    Aztec MSK.
  - **Behavior**:
    - Converts `value` (e.g. hex-encoded field element) to UTF-8 `Data`.
    - Calls `storeMasterSecretData(data)`:
      - Deletes any existing item via `deleteMasterSecretInternal`.
      - Creates a `SecAccessControl` using `makeMskAccessControl()`:
        - **Simulator**: no biometric flags.
        - **Device**: `.biometryAny`.
      - Adds a new generic-password Keychain item with `SecItemAdd` (`kSecClassGenericPassword`,
        `mskService`, `mskAccount`, the access control, and the value).

- **`loadMasterSecret()`**
  - **JS/TS usage**: called by `EcdsaR256AuthenticatorService.getSecretKey` to reconstruct `Fr` from
    the MSK string.
  - **Behavior**:
    - Calls `loadMasterSecretData()`:
      - Builds a Keychain query that returns the data and matches one item.
      - Constructs an `LAContext` via
        `createContext("Authenticate to load master secret", duration: 3)`.
      - Attaches the context as `kSecUseAuthenticationContext`.
      - Calls `SecItemCopyMatching` – on device, this will **trigger Face ID / Touch ID** due to
        `.biometryAny`.
    - If data is found, decodes it as UTF-8 string and returns it.

- **`masterSecretExists()`**
  - **JS/TS usage**: used before storing the MSK to avoid double-creating it.
  - **Behavior**:
    - Calls `masterSecretExistsInternal()`:
      - Builds an `LAContext` with a localized reason.
      - Queries Keychain for a matching MSK item with `kSecUseAuthenticationContext` and
        `kSecReturnData = false`.
      - Interprets the `SecItemCopyMatching` status as **exists / does not exist**.

- **`deleteMasterSecret()`**
  - **JS/TS usage**: used in reset flows to wipe the MSK.
  - **Behavior**:
    - For logging, calls `masterSecretExistsInternal()` before and after deletion.
    - Calls `deleteMasterSecretInternal()` which performs `SecItemDelete` on the MSK Keychain query.

---

## When Face ID is triggered

On a physical iOS device with biometrics enabled, these are the effective behaviors (simulator skips
biometric enforcement in several places):

| Operation                                      | Face ID Triggered? | Why / where it happens                                                                                             |
| ---------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------ |
| **MSK Write** (`storeMasterSecret`)            | ❌ No              | `SecItemAdd` with `.biometryAny` defines access control but does not require user presence to store the value.     |
| **MSK Read** (`loadMasterSecret`)              | ✅ Yes             | `SecItemCopyMatching` uses an `LAContext` and the item is gated by `.biometryAny`, so reading requires biometrics. |
| **MSK Exists Check** (`masterSecretExists`)    | ✅ Yes             | Existence check uses `SecItemCopyMatching` with an `LAContext` for an item protected by `.biometryAny`.            |
| **MSK Delete** (`deleteMasterSecret`)          | ❌ Typically no    | `SecItemDelete` removes the item; access control normally does not require user auth just to delete it.            |
| **SE Key Generation** (`createSigningPrivkey`) | ❌ No              | Creating `SecureEnclave.P256.Signing.PrivateKey(accessControl: ...)` does not itself require user auth.            |
| **SE Key First Activation** (`createKeyPair`)  | ✅ Once            | After creation, `getSigningPrivkeyWithContext` reads the key using an `LAContext`, prompting biometrics.           |
| **SE Signing** (`sign`)                        | ✅ Yes             | `getSigningPrivkeyWithContext(..., usage: "Authenticate to sign")` wraps the key with an `LAContext` for use.      |
| **SE Key Existence** (`hasKey`)                | ❌ No              | Uses `store.readKey(account:)` without an explicit `LAContext`; only a boolean is returned.                        |
| **SE Public Key Read** (`fetchPublicKey`)      | ❌ No              | Reads from `store.readKey(account:)` and only returns the public key.                                              |
| **SE Key Delete** (`deleteKeyPair`)            | ❌ Typically no    | Deletion uses `store.deleteKey(...)`; deleting the reference normally does not require biometrics.                 |

---

## Security properties

### Master Secret Key (MSK)

- **Extractable**: yes – after a successful biometric-gated `loadMasterSecret` call, the MSK is
  returned to JS/TS as a string.
- **Protection**:
  - On device, reading or checking the MSK requires successful Face ID / Touch ID.
  - The item is only available when the device is unlocked (`kSecAttrAccessibleWhenUnlocked`).
- **Implications**:
  - A fully compromised app process **after** the user has authenticated could exfiltrate the MSK.
  - In return, you gain a root secret that can be backed up or migrated and used to recover
    accounts.

### Secure Enclave signing key

- **Extractable**: no – Secure Enclave P-256 signing keys are non-exportable.
- **Protection**:
  - Use is gated by `.biometryAny` via the `SecAccessControl` on the underlying key and enforced
    through `LAContext`.
  - The private key material never leaves hardware; only signatures and the associated public key
    are observable.
- **Implications**:
  - Even with a compromised process, an attacker **cannot export** the private signing key.
  - They may still be able to obtain signatures if they can cause or bypass biometric prompts (e.g.
    physical access to device).

---

## MSK vs. signing key: similarities and differences

- **Similarities**
  - **Both are biometric-gated on device**: MSK via Keychain + `.biometryAny`, signing key via
    Secure Enclave + `.biometryAny`.
  - **Both back account access** in the Obsidion wallet: the MSK as the root Aztec secret, the
    signing key as the ECDSA authenticator.

- **Differences**
  - **Location**:
    - **MSK**: stored as raw bytes in Keychain.
    - **Signing key**: stored inside Secure Enclave; only a handle is stored in Keychain.
  - **Exportability**:
    - **MSK**: exportable after biometric auth.
    - **Signing key**: non-exportable; only signatures and public key can be read.
  - **Recovery model**:
    - **MSK**: can be backed up and restored (e.g. via seed phrase or other mechanism) and then
      re-stored in Keychain.
    - **Signing key**: bound to the current device; if the device is lost, a new signing key must be
      provisioned, but accounts can be recovered using the MSK.

---

## How it is used from TypeScript

Within `@obsidion/sdk` and the mobile wallet:

- `EcdsaR256AuthenticatorService`:
  - Uses `secureKeysAPI.storeMasterSecret` / `loadMasterSecret` to persist and retrieve the Aztec
    **master secret**.
  - Uses `secureKeysAPI.createKeyPair`, `hasKey`, `fetchPublicKey`, and `sign` to manage and use the
    Secure Enclave signing key.
- The authenticator class (`EcdsaRAuthenticator`) receives:
  - The EcdsaR256 module contract address.
  - The public key data.
  - The `secureKeysAPI` instance and key alias.
  - It then delegates all signing operations down into the Secure Enclave through this bridge.

This design gives you a **recoverable root secret (MSK)** plus a **non-extractable hardware signing
key**, both consistently exposed to the JS layer via `react-native-keys`.
