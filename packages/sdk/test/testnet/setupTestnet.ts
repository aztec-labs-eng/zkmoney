/**
 * Testnet harness for U18 SDK E2E gates.
 *
 * Mirrors the sandbox `setupTest` (../utils/helper.ts) but targets the
 * Aztec public testnet (URL pinned in `@obsidion/core/constants`) and
 * pays fees via the deployed `SponsoredFPC` so the test account does NOT
 * need pre-funded fee juice.
 *
 * Default behavior:
 *   - Connects to `TESTNET_NODE_URL` from `@obsidion/core/constants`
 *     (https://rpc.testnet.aztec-labs.com).
 *   - Generates a fresh K256 signing key + secret key per process via
 *     `Fr.random()` — no operator setup. Deploys the test account via
 *     SponsoredFPC; the on-chain account contract lives only for the
 *     suite's lifetime.
 *   - Faucets / mints the test token via the standard testnet faucet
 *     flow (same as the mobile wallet).
 *
 * Optional env:
 *   TESTNET_NODE_URL_OVERRIDE  — point at a different testnet node
 *                                (forks, staging). Defaults to the
 *                                canonical URL from `@obsidion/core`.
 *   TESTNET_SKIP=1             — skip every testnet suite. Use in CI;
 *                                the suites are a manual / pre-merge
 *                                gate.
 */
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { type SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { TESTNET_NODE_URL } from "@obsidion/core/constants"

import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"

export interface TestnetSetupResult {
  wallet: ObsidionWalletTest
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  /** Account address used for sending. Stable per process. */
  fromAddress: AztecAddress
  /** Resource cleanup at suite teardown — closes the node client / pxe. */
  teardown: () => Promise<void>
}

export async function setupTestnet(): Promise<TestnetSetupResult> {
  const nodeUrl = process.env.TESTNET_NODE_URL_OVERRIDE ?? TESTNET_NODE_URL

  // Implementation sketch:
  //
  //   1. const node = createAztecNodeClient(nodeUrl)
  //   2. const wallet = await ObsidionWalletTest.create(node)
  //   3. const signingKey = Fr.random().toBuffer()
  //      const secretKey = Fr.random()
  //      Fresh keys per process — no env, no operator pre-setup. Account
  //      lives only for the suite's lifetime; SponsoredFPC pays for the
  //      deployment.
  //   4. Wire SponsoredFPC: call `getSponsoredFPCInstance()`; if the
  //      testnet PXE doesn't already know the artifact, register it:
  //      `await wallet.pxe.registerContract({ instance, artifact: SponsoredFPCContractArtifact })`.
  //      Build the fee method via `getSponsoredFeePaymentMethod(wallet.pxe)`.
  //   5. Construct a `MasterKeyProvider` consistent with
  //      `EcdsaK256AlphaAuthProvider` so `wallet.proveCancel` can derive
  //      ovsk/tsk in-process from the freshly-generated `secretKey`.
  //   6. Construct an `IPendingTxStore` (use `InMemoryPendingTxStore` —
  //      testnet runs are single-process).
  //   7. Faucet/mint the test token if a transfer scenario needs balance.
  //   8. Hand back the wallet + fee method + fromAddress + teardown.
  //
  // Until that's filled in, throw — operator must finish wiring before
  // running the testnet suite. README.md documents the operator runbook.
  void nodeUrl
  throw new Error(
    "setupTestnet implementation pending — see README.md for the operator runbook",
  )
}

/**
 * Skip-gate for the testnet suite. Used in `describe.skipIf(...)` so a
 * developer running `pnpm test` from a clean checkout doesn't see red.
 *
 * The testnet URL is pinned in `@obsidion/core/constants` so it does NOT
 * gate suite execution. The opt-out is the explicit `TESTNET_SKIP=1` flag
 * (intended for CI), or the absence of an `it`-body filling in (which
 * keeps every suite as `it.todo` until an operator runs them).
 */
export function skipUnlessTestnet(): boolean {
  return process.env.TESTNET_SKIP === "1"
}
