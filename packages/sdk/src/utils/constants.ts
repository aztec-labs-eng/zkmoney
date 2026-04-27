// Backward-compat re-export shim.
//
// The canonical home for shared constants is `@obsidion/core/constants`.
// This module retains only the SDK-local constants whose consumers are
// SDK-internal (and so don't meet the cross-cutting bar for core), plus
// alpha-cleanup constants that U5 will delete.
//
// New code should import directly from `@obsidion/core/constants` where possible.

export * from "@obsidion/core/constants"

// ── SDK-local: stays in SDK ──────────────────────────────────────────

/**
 * Padding capacity for alpha account entrypoint witness arrays.
 * Used by the alpha auth providers (WebAuthnAlphaAuthProvider,
 * EcdsaK256AlphaAuthProvider). Survives U5's alpha cleanup.
 */
export const MAX_WITNESS_LEN = 500

/**
 * Slot used by alpha account entrypoint when pushing intent capsules.
 * Single in-tree consumer: ObsidionAccountEntrypoint.
 */
export const CAPSULE_SLOT = 1234

// ── Scheduled for deletion in U5 (alpha drops modules + recovery) ────

export const MAX_INSTALL_KEYS_LEN = 500

// Keep in sync with contracts/authenticators/recovery/src/recovery_authwit.nr
export const MPK_JWT_CAPSULE_SLOT = 0x42f0dc5an // 1123986106 == keccak256("mpkJwtRecoveryCapsuleSlot")[0:4]
export const MAX_RECOVERY_WITNESS_LEN = 3
export const JWK_SERIALIZED_LEN = 1339
