/**
 * U18 testnet E2E: full Speed Up flow against a real testnet. Validates
 * R24 — the speed-up tx re-runs the original payload, so on a winning
 * speedup the recipient receives the transferred tokens (real payload
 * executed end-to-end on testnet, not just a fee replay).
 *
 * **Manual / pre-merge gate.** Skipped when `TESTNET_NODE_URL` is absent.
 */
import { describe, it, beforeAll, afterAll, expect } from "vitest"

import { setupTestnet, skipUnlessTestnet } from "./setupTestnet.js"
import type { TestnetSetupResult } from "./setupTestnet.js"

describe.skipIf(skipUnlessTestnet())("Speed Up — testnet E2E", () => {
  let setup: TestnetSetupResult

  beforeAll(async () => {
    setup = await setupTestnet()
  }, 5 * 60_000)

  afterAll(async () => {
    await setup?.teardown()
  })

  it.todo(
    "wallet.sendTx → wallet.proveSpeedUp(_, 2) → submit → poll → " +
      "exactly one mines",
  )

  it.todo(
    "speedup wins → recipient.getNotes(token) decrypts to the transferred amount",
  )

  it.todo("sender's balance reflects exactly ONE transfer's worth, not two")

  it.todo(
    "losing leg's tx receipt is DROPPED and never later flips to MINED",
  )

  it.todo(
    "3× repeat with multiplier 2× — log per-run race-window numbers " +
      "to test-results/testnet/speedup-tx.jsonl",
  )

  /**
   * Note on payload byte-equality: the speed-up tx must reuse the
   * original `executionPayload` byte-for-byte (R24 paylink-ciphertext
   * preservation also relies on this). The test should hash the payload
   * passed into `proveSpeedUp` against the persisted record's
   * `executionPayload` to assert byte equality before submission.
   */
})
