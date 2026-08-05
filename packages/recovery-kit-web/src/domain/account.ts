import type { EnvironmentId } from "./environment"

export interface AccountMatrixEntry {
  envId: EnvironmentId
  address: string
  found: boolean
}

export interface ConnectedAccount {
  method: "passkey" | "master-secret"
  label: string
  /** Per-environment derivation result, seeds the scan scope. */
  matrix: AccountMatrixEntry[]
}

/**
 * One L2 account address the MSK derives: a function of (MSK, account contract class ID, rollup
 * version). A new account contract version means a new class ID and therefore a new address even
 * on the same rollup; the same contract also compiles to a different class ID (different
 * bytecode/vkeys) on each rollup, so addresses never carry over between rollup versions.
 */
export interface L2Account {
  id: string
  rollupVersion: string
  /** Account contract version, e.g. "ObsidionAccountAlphaV1". */
  contractVersion: string
  /** Class ID uniquely identifying that contract's compiled artifact on that rollup. */
  classId: string
  address: string
  /** Active: the account exists on that rollup. Empty: derived, nothing on chain. */
  status: "active" | "empty"
}
