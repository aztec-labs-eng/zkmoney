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

