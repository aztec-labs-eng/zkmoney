/**
 * U18 testnet E2E: full Cancel flow against a real testnet (30-60s block
 * window). Sandbox can't exercise the race window because blocks mine
 * under a second; testnet's window is the minimum environment that
 * actually validates R15 joint-state polling + R16 duplicate-nullifier
 * detection in realistic time.
 *
 * **Manual / pre-merge gate, NOT a CI job.** Skipped automatically when
 * `TESTNET_NODE_URL` is absent. Funded via SponsoredFPC — no L1 fee
 * juice required.
 *
 * Run:
 *   TESTNET_NODE_URL=https://… pnpm --prefix packages/sdk test:testnet
 */
import { describe, it, beforeAll, afterAll, expect } from "vitest"

import { setupTestnet, skipUnlessTestnet } from "./setupTestnet.js"
import type { TestnetSetupResult } from "./setupTestnet.js"

describe.skipIf(skipUnlessTestnet())("Cancel — testnet E2E", () => {
  let setup: TestnetSetupResult

  beforeAll(async () => {
    setup = await setupTestnet()
  }, 5 * 60_000)

  afterAll(async () => {
    await setup?.teardown()
  })

  it.todo(
    "wallet.sendTx({ wait: NO_WAIT }) → wallet.proveCancel → submit → " +
      "poll both legs at 1Hz until terminal → assert one of " +
      "[mined-as-original, mined-as-replacement]",
  )

  it.todo(
    "3× repeat: capture per-run proving wall-clock and time-to-mine; " +
      "log to test-results/testnet/cancel-tx.jsonl for the U17 measurement gate",
  )

  /**
   * Sketch:
   *   const transferTx = await tokenContract.methods
   *     .transfer_in_private(setup.fromAddress, recipient, amount, nonce)
   *     .send({ wait: NO_WAIT, fee: { paymentMethod: setup.sponsoredFeePaymentMethod } })
   *
   *   const originalTxHash = transferTx.txHash.toString()
   *
   *   const cancelResult = await setup.wallet.proveCancel(originalTxHash)
   *   if ("skipped" in cancelResult) {
   *     // R6 already-mined path; treat as terminal mined-as-original.
   *     return
   *   }
   *   const cancelSubmit = await cancelResult.provenCancelTx.send({ wait: NO_WAIT })
   *
   *   // Poll both legs at 1Hz, accept whichever terminal state actually
   *   // occurred (testnet variance is intentional). Use
   *   // expect.toBeOneOf([...]) per the plan.
   */
})
