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

/**
 * MODULE_ID and RecoveryTransactionResult are scheduled for deletion in U5
 * (alpha drops the account-modules and recovery-authwit systems). They live
 * here temporarily so U3 can ship without breaking transitive consumers
 * before the deletion sweep lands.
 */
export enum MODULE_ID {
  AUTH = 0,
  RECOVERY = 1,
  DELEGATE = 2,
}

export type RecoveryTransactionResult = {
  txPromise: Promise<import("@obsidion/core/types").BaseTransactionResult>
  txHash: Promise<string>
}
