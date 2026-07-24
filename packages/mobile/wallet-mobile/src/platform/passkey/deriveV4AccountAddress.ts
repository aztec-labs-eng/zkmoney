import type { Fr } from "@aztec/aztec.js/fields"
import { GENERATIONS } from "@obsidion/core/constants"
import { NETWORK } from "../../config"
import {
  bindGenerationToolchainUnlocked,
  withFrozenToolchainLease,
} from "../generationToolchain"

/**
 * v4-class account-address derivation from a master secret — the frozen
 * counterpart to the v5 `ObsidionWallet.deriveAccountAddress`, injected into the
 * dual-generation recovery selector so a cache-cleared v4 owner's key can be
 * matched against its v4-era stored address.
 *
 * NOT pure hashing: the address preimage runs through the v4 account contract's
 * class id, whose MegaHonk VK-to-fields step (`vkAsFieldsMegaHonk`) is
 * generation-specific — a v4 VK (4064B) must be hashed on the v4 bb handle, not
 * the ambient v5 one. So the derivation is wrapped in the frozen toolchain lease
 * (binds bb → BBRNV4) and canonical is rebound afterward, exactly as the exit
 * flow flips generations. Production passkey accounts only
 * (`obsidionAccountAlpha`); a test-mode ECDSA account has no real v4 mainnet
 * identity to restore.
 *
 * Realm boundary: the v4 sdk snapshot resolves `@aztec/*` into its own physical
 * install, so a v5-realm `Fr` is foreign to the v4 account machinery — serialize
 * to hex and re-parse into a v4-realm `V4Fr`, and reach the v4 sdk with the same
 * synchronous `require` `createV4BootWallet` uses (a static import trips Metro's
 * async-chunk boot crash on RN dev builds).
 *
 * The v4 `ObsidionAccountContractManager` captures `ContractService.getInstance()`
 * in a field initializer at construction — the derivation never uses it, but the
 * capture throws if no v4 singleton exists yet (as at login time). Ensure a
 * network-only singleton and, if we created it, reset it so the migration boot
 * still initializes its own storage-backed instance.
 */
export async function deriveV4AccountAddress(msk: Fr): Promise<string> {
  const frozen = GENERATIONS.find((g) => g.status === "frozen")
  const canonical = GENERATIONS.find((g) => g.status === "canonical")
  if (!frozen) throw new Error("deriveV4AccountAddress: no frozen generation in GENERATIONS")

  const {
    ObsidionAccountContractManager,
    getHardcodedArtifact,
    DEFAULT_CONTRACTS,
    ContractService,
    V4Fr,
  } = require("@obsidion/sdk-mobile-v4") as typeof import("@obsidion/sdk-mobile-v4")

  try {
    // Frozen lease: binds the ambient native bb to the v4 fork for the VK-to-fields
    // step, and bars a concurrent canonical pass from flipping it mid-derivation.
    return await withFrozenToolchainLease(frozen.version, async () => {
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
        const manager = await ObsidionAccountContractManager.create(
          v4Msk,
          { artifact, contractName },
          false,
        )
        return (await manager.getCompleteAddress()).address.toString()
      } finally {
        if (createdSingleton) ContractService.resetInstance()
      }
    })
  } finally {
    // The frozen lease leaves the ambient handle on the v4 fork; rebind canonical
    // so the rest of the app proves on v5.
    if (canonical) await bindGenerationToolchainUnlocked(canonical.version)
  }
}
