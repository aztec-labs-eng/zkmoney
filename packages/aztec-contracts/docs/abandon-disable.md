# Abandon Disable Feature Refactor

**Status**: Completed  
**Date**: January 2026

## Background: Why Disable Was Removed

The "disable" feature for authenticators and signing keys has been abandoned due to fundamental
limitations in private state verification. This is documented in detail in
`private-state-security-analysis.md`.

### The Devil's Proof Problem

The core issue is that Aztec's private execution cannot securely prove the non-existence of a
nullifier:

1. **Honest execution**: When a note is "disabled" (nullified), the PXE can find the note, compute
   its nullifier, and check if the nullifier exists on-chain.

2. **Malicious execution**: A compromised PXE can simply lie about the nullifier check result. Since
   nullifier existence checks are unconstrained oracles, there's no cryptographic proof.

3. **Result**: An attacker with a compromised key could still sign transactions even after the key
   was "disabled", because they can use a malicious PXE that ignores the disable.

### Why This Is Different From enable_authenticator

- **Enabling** is provable: We can prove a note EXISTS by reading it with a constrained
  `get_note()`. The note content and existence is verified in the circuit.
- **Disabling** is NOT provable: We cannot prove a nullifier EXISTS (which would mean the note is
  disabled) because the check is unconstrained.

## What Was Removed

### Noir Contracts

#### `contracts/account/src/main.nr`

- Removed `NULLIFIED` from `AuthenticatorStatus` enum
- Removed `disable_authenticator()` method
- Updated storage comment to clarify disabling is not supported
- Simplified `get_authenticator_status()` - now only returns ENABLED or DISABLED

#### `contracts/account/src/bool_note.nr`

- Removed `is_note_nullified()` helper function

#### `contracts/authenticators/ecdsa-k256/src/main.nr`

- Removed `uninstall()` method
- Removed `is_uninstalled()` view method
- Updated storage comment to clarify uninstalling is not supported
- Removed import of `is_note_nullified` from utils

#### `contracts/authenticators/ecdsa-k256/src/utils.nr`

- Removed `is_note_nullified()` function
- Kept `view_note_unconstrained()` for other uses

### TypeScript Files

#### `src/obsidion/ObsidionAccount.ts`

- Removed `NULLIFIED` from `AuthenticatorStatus` enum
- Added comment explaining why disable is not supported

#### `src/services/interfaces.ts`

- Removed `getUninstallCall()` from `ObsidionAuthenticatorService` interface

#### `src/services/EcdsaK256AuthenticatorService.ts`

- Removed `isUninstalled()` method
- Removed `getUninstallCall()` method

#### `src/services/WebAuthnAuthenticatorService.ts`

- Removed `getUninstallCall()` method

#### `src/services/MobilePasskeyAuthenticatorService.ts`

- Removed `getUninstallCall()` method

#### `src/services/DevModeAuthenticatorService.ts`

- Removed `getUninstallCall()` method

### Test Files

#### `test/account/lazy.test.ts`

- Deleted entirely (lazy mode was already removed in nuke-lazy refactor)

#### `test/account/non-lazy.test.ts`

- Removed "E2E obsidion account tests - uninstall pubkey and disable authenticator" describe block
- Removed "should fail with 'only obsidion account can disable authenticator'" test
- Removed "should fail with 'pubkey index has to be greater than LAZY_VALIDATION_PUBKEY_INDEX'" test
- Removed "should fail when using a disabled authenticator in non-lazy mode" test
- Removed "should fail when trying non-lazy mode after uninstalling (nullifying) a pubkey" test
- Updated imports to remove `LazyModeStatus`
- Updated TamperedCapsuleEntrypoint class to use `isSetup` instead of `isLazy`

## Security Implications

### What Users Should Do If Compromised

Since disabling is not supported, if a user's signing key or authenticator is compromised:

1. **Migrate to a new account**: Create a new account with fresh keys
2. **Transfer assets**: Move all assets from the old account to the new one
3. **Inform protocols**: Update any protocol registrations to the new account address

### Future Work

The `private-state-security-analysis.md` document outlines potential future solutions:

1. **Public nullifier checks**: Check nullifier existence in public execution
2. **Zero-tolerance public revocation**: Hybrid approach with public state for revocation
3. **Wait for protocol improvements**: Future Aztec versions may provide better primitives

## Notes

- The recovery module's `uninstall()` method is KEPT because it serves a different purpose
  (canceling pending recovery notes, not revoking keys)
- Artifact files (`*.ts` in `src/artifacts/`) will be regenerated when contracts are recompiled
- The `dist/` directory files will be rebuilt with `pnpm build`
