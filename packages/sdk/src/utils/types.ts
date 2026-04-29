// Backward-compat re-export shim.
//
// The canonical home for shared types is `@obsidion/core/types`.
// This module retains only the SDK-local types that depend on SDK-internal
// modules (and are therefore not movable into the leaf core package).
//
// New code should import directly from `@obsidion/core/types` where possible.

export * from "@obsidion/core/types"

import { type AztecAddress } from "@aztec/stdlib/aztec-address"
import { JwtInput } from "../email/utils.js"

/**
 * EmailParams stays in SDK — its `JwtInput` dependency from email/utils.js
 * pulls JWT processing helpers that are not appropriate for the leaf
 * @obsidion/core package.
 */
export interface EmailParams {
  emailRegistryAddr: AztecAddress
  processedJwt: JwtInput
}

