/**
 * Real-PXE integration test for the entrypoint_cancel nullifier-collision
 * invariant (R16). Two `cancellable=true` txs sharing the same `tx_nonce`
 * (one regular `entrypoint`, one `entrypoint_cancel`) must produce the same
 * tx-nullifier — exactly one mines.
 *
 * **Operator-run.** Requires a running Aztec sandbox at the URL configured
 * in `packages/sdk/test/utils/constants.ts`. Skipped silently when
 * `SKIP_REAL_PXE=1`. Use `pnpm --prefix packages/sdk test
 * test/alpha_account/cancel-race.test.ts` after `aztec start
 * --local-network` is up.
 *
 * Plan: U17, real-PXE coverage of R15/R16 — load-bearing for
 * `entrypoint_cancel`'s nullifier domain. The nullifier emission relies on
 * `push_tx_nullifier_if_cancellable(context, true, tx_nonce)` matching the
 * regular `entrypoint`'s emission.
 */
import { describe, it, beforeAll, expect } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

import { TIMEOUT } from "../utils/index.js"
import { setupTest } from "../utils/helper.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"

const skipRealPxe = process.env.SKIP_REAL_PXE === "1"

describe.skipIf(skipRealPxe)("cancel-race (real-PXE)", () => {
  let wallet: ObsidionWalletTest

  beforeAll(async () => {
    const setup = await setupTest(false)
    wallet = setup.wallet
  }, TIMEOUT)

  it.todo(
    "regular entrypoint + entrypoint_cancel sharing tx_nonce → exactly one mines",
  )

  it.todo(
    "duplicate-nullifier rejection shape from cancel-of-mined matches error-shapes.ts",
  )

  it.todo(
    "joint-state R15 fence-precedence: replacement.M+ wins over original.P",
  )

  /**
   * The above scenarios require:
   *   1. `wallet.sendTx(transferRequest, { wait: NO_WAIT })` to capture
   *      `originalTxHash` and `tx_nonce` from the persisted record.
   *   2. `wallet.proveCancel(originalTxHash)` to build the cancel tx.
   *   3. `provenCancelTx.send({ wait: NO_WAIT })` to submit the cancel.
   *   4. Polling both legs at 1Hz until terminal.
   *   5. Assertions against the joint-state classifier outputs from
   *      `TxLifecycleService.startRace`.
   *
   * The harness for steps 1-4 is `setupTest`'s wallet + a local
   * `TxLifecycleService` instance constructed with the wallet's
   * `pendingTxStore` and a `TxRaceStorage` backed by an
   * `EncryptedStorageAdapter` over an in-memory CryptoProvider. See
   * `packages/front-core/test/services/TxRaceStorage.test.ts` for the
   * adapter wiring. Phase N implementations land here.
   */
})
