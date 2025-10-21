# Obsidion Mobile Wallet

A React Native Expo app for testing the compatibility of `@obsidion/front-core` business logic in a
mobile environment.

## Purpose

This mobile app serves as a testing ground for:

- Validating front-core's business logic on React Native
- Testing storage adapters with AsyncStorage
- Ensuring Aztec.js compatibility in React Native JavaScript environment
- Preparing for future native module integration

## Setup

1. **Install dependencies**:

   ```bash
   cd /path/to/obsidion-wallet
   pnpm install
   ```

2. **Build front-core**:

   ```bash
   pnpm --prefix packages/front-core build
   ```

3. **Start the Expo development server**:

   ```bash
   cd packages/wallet-mobile
   pnpm start
   ```

4. **Run on device/simulator**:
   - iOS: `pnpm ios` or scan QR code with Expo Go
   - Android: `pnpm android` or scan QR code with Expo Go
   - Web: `pnpm web`

## Architecture

### Storage Layer

- **AsyncStorageAdapter**: React Native implementation of `IStorageAdapter`
- **StorageProviderNative**: React Native version of the storage context provider
- **useStorageNative**: Hook that initializes all storage services with AsyncStorage

### Core Integration

- Uses `ObsidionCoreProvider` from front-core for business logic
- Implements React Native-specific polyfills for crypto and networking
- Provides mock implementations for web-specific hooks

## Current Status

✅ **Working**:

- Front-core provider integration
- AsyncStorage adapter
- Basic UI and navigation
- Storage context management

🚧 **In Progress**:

- Account creation testing
- Network connectivity validation
- Aztec.js compatibility verification

❌ **TODO**:

- WebAuthn native module integration
- Secure storage implementation
- Push notifications
- Biometric authentication

## Key Files

- `App.tsx` - Main app component with provider setup
- `src/adapters/AsyncStorageAdapter.ts` - React Native storage implementation
- `src/contexts/StorageProviderNative.tsx` - Native storage provider
- `src/hooks/useStorageNative.ts` - Native storage hook

## Development Notes

- Uses Expo Go for rapid development and testing
- Implements the same storage interface as web version
- Can be ejected to bare React Native when native modules are needed
- Follows the same provider pattern as wallet-web for consistency

## Next Steps

1. Test account creation and wallet functionality
2. Validate network requests and PXE connectivity
3. Test token operations and balance management
4. Implement proper error handling and loading states
5. Add native modules when needed (WebAuthn, secure storage, etc.)

---

manually imported due to dep loading issue

    "@noble/ciphers": "^2.0.1",
    "@noble/hashes": "^2.0.1",
    "@noble/secp256k1": "^3.0.0",
    "@peculiar/asn1-ecc": "^2.5.0",
    "@peculiar/asn1-schema": "^2.5.0",
    "@peculiar/asn1-x509": "^2.5.0",
    "@zk-kit/utils": "^1.4.1",
    "base64-js": "^1.5.1",
    "date-fns": "^4.1.0",
    "debug": "^4.4.3",
    "ieee754": "^1.2.1",
    "invariant": "^2.2.4",
