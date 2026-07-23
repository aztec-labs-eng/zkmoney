import type { Fr } from "@aztec/aztec.js/fields"
import { NETWORK } from "../../config"

/**
 * Pure v4-class account-address derivation from a master secret — the frozen
 * counterpart to the v5 `ObsidionWallet.deriveAccountAddress`, injected into the
 * dual-generation recovery selector so a cache-cleared v4 owner's key can be
 * matched against its v4-era stored address.
 *
 * No PXE, no node, no proving: the address preimage is `secretKey + account
 * artifact + DEFAULT_ACCOUNT_SALT + derived public keys`, so a bundled artifact
 * and the manager's pure `getCompleteAddress()` reproduce the address the v4 app
 * originally created. Production passkey accounts only (`obsidionAccountAlpha`);
 * a test-mode ECDSA account has no real v4 mainnet identity to restore.
 *
 * Realm boundary: the v4 sdk snapshot resolves `@aztec/*` into its own physical
 * install, so a v5-realm `Fr` is a foreign object to the v4 account machinery.
 * Cross it the way the migration exit does — serialize to hex and re-parse into
 * a v4-realm `V4Fr`. The v4 sdk is reached with the same synchronous `require`
 * `createV4BootWallet` uses (a static import trips Metro's async-chunk boot
 * crash on RN dev builds).
 *
 * The v4 `ObsidionAccountContractManager` captures `ContractService.getInstance()`
 * in a field initializer at construction — the derivation never uses it, but the
 * capture throws if no v4 singleton exists yet (as at login time). Ensure a
 * network-only singleton around the derivation and, if we created it, reset it so
 * the migration boot still initializes its own storage-backed instance.
 */
export async function deriveV4AccountAddress(msk: Fr): Promise<string> {
  const {
    ObsidionAccountContractManager,
    getHardcodedArtifact,
    DEFAULT_CONTRACTS,
    ContractService,
    V4Fr,
  } = require("@obsidion/sdk-mobile-v4") as typeof import("@obsidion/sdk-mobile-v4")

  let createdSingleton = false
  try {
    ContractService.getInstance()
  } catch {
    // NETWORK is the v5-realm enum; the v4 getInstance only truthiness-checks it
    // (and compares === its own SANDBOX), so the same string value crosses fine.
    ContractService.getInstance(undefined, undefined, undefined, NETWORK as never)
    createdSingleton = true
  }

  try {
    const v4Msk = V4Fr.fromString(msk.toString())
    const contractName = DEFAULT_CONTRACTS.obsidionAccountAlpha
    const artifact = await getHardcodedArtifact(contractName)
    const manager = await ObsidionAccountContractManager.create(v4Msk, { artifact, contractName }, false)
    const completeAddress = await manager.getCompleteAddress()
    return completeAddress.address.toString()
  } finally {
    if (createdSingleton) ContractService.resetInstance()
  }
}
