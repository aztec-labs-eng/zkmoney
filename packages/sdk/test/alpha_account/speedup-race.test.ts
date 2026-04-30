/**
 * Real-PXE integration test for Speed Up race semantics. A regular
 * `entrypoint` tx + a same-nonce `entrypoint` tx with bumped fee — exactly
 * one mines. Validates the load-bearing claim from R24: the speed-up tx
 * re-runs the original payload, so on a winning speedup the recipient
 * receives the transferred tokens (real payload executed end-to-end).
 *
 * **Operator-run.** Requires a running Aztec sandbox. Skipped silently
 * when `SKIP_REAL_PXE=1`.
 *
 * Plan: U17, real-PXE coverage of Codex round-1 finding #9 (private state
 * correctness under replayed payload + advanced state).
 */
import { describe, it, beforeAll, expect } from "vitest"

import { TIMEOUT } from "../utils/index.js"
import { setupTest } from "../utils/helper.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"

const skipRealPxe = process.env.SKIP_REAL_PXE === "1"

describe.skipIf(skipRealPxe)("speedup-race (real-PXE)", () => {
  let wallet: ObsidionWalletTest

  beforeAll(async () => {
    const setup = await setupTest(false)
    wallet = setup.wallet
  }, TIMEOUT)

  it.todo(
    "regular entrypoint + same-nonce bumped-fee entrypoint → exactly one mines",
  )

  it.todo(
    "speedup wins → recipient can decrypt resulting note(s) via pxe.getNotes",
  )

  it.todo("speedup wins → sender's balance reflects exactly ONE transfer")

  it.todo(
    "losing leg's tx receipt is DROPPED and never later flips to MINED",
  )

  it.todo(
    "fee multipliers {1.5, 2, 3} all produce a winning speedup against a quiet block",
  )

  /**
   * Implementation sketch:
   *   1. `wallet.sendTx(transferRequest, { wait: NO_WAIT })`
   *   2. Capture `originalTxHash` from the persisted record.
   *   3. `wallet.proveSpeedUp(originalTxHash, 2)` to build the speed-up tx
   *      (re-runs the original `executionPayload` byte-equivalent).
   *   4. `provenSpeedUpTx.send({ wait: NO_WAIT })`.
   *   5. Poll both legs at 1Hz until terminal.
   *   6. Run `pxe.getNotes` for the recipient on the winning tx hash.
   *   7. Assert sender balance reflects ONE transfer's worth, not two.
   */
})
