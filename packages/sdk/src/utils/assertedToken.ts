import type { AztecAddress } from "@aztec/aztec.js/addresses"
import type { Capsule } from "@aztec/stdlib/tx"
import { buildSeedCapsule } from "@oxide/oxide-client/capsules.js"

/**
 * Build the per-tx seed capsule the vendored `AssertedToken` contract reads in
 * `AssertedNote::create` → `next_randomness` → `capsules::load(SEED_CAPSULE_SLOT).unwrap()`.
 *
 * Production write paths route through `TokenService.sendToken` /
 * `TokenBridgeService` which delegate to oxide's `submit()` and seed the
 * capsule themselves. Use this helper only for direct `.send()` callsites
 * (mint_to_private setup, paylink deposit/claim that internally calls
 * `transfer_private_to_private`, etc.) where the call bypasses `submit()`.
 *
 * The seed is a per-tx random value — the contract does not assert any
 * relation to a deterministic source.
 */
export function buildAssertedTokenSeedCapsule(tokenAddress: AztecAddress): Capsule {
  return buildSeedCapsule(tokenAddress)
}
