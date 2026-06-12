/**
 * Testnet E2E: capture the actual node duplicate-nullifier rejection
 * shape and pin it in `error-shapes.ts`.
 *
 * **Critical.** This is the test that sets what
 * `TxLifecycleService.startRace` matches against in production. Sandbox
 * vs testnet shape divergence is a known risk — if shapes differ,
 * `error-shapes.ts` must accept BOTH variants.
 *
 * **Capture-only mode.** This test does NOT mutate `error-shapes.ts` —
 * it logs the captured shape, runs the matcher against it, and writes
 * the captured fields to `test-results/testnet/duplicate-nullifier-shape.json`
 * for the operator to feed into the matcher update. If the current
 * matcher returns `false` for the captured shape, a console.warn is
 * emitted but the test does not fail — the structural assertions
 * (Error, non-empty message) still hold.
 *
 * Skipped when `TESTNET_NODE_URL` is absent.
 */
import { describe, it, beforeAll, afterAll, expect } from "vitest"
import { ExecutionPayload, TxHash } from "@aztec/stdlib/tx"
import { NO_WAIT } from "@aztec/aztec.js/contracts"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"

import { setupTestnet, skipUnlessTestnet } from "./setupTestnet.js"
import type { TestnetSetupResult } from "./setupTestnet.js"
import { ProvenTx } from "../../src/obsidion/ProvenTx.js"
import { proveTxWithProgress } from "../../src/obsidion/proving-progress-helpers.js"
import type { PendingTxRecord } from "../../src/obsidion/pending/types.js"

/**
 * Mirrors the regex in
 * `packages/front-core/src/core/services/transactions/error-shapes.ts`
 * (`DEFAULT_DUPLICATE_NULLIFIER_MATCHER`). Inlined because SDK sits
 * below front-core in the package graph and cannot import it. Keep in
 * sync if the upstream regex changes — this test exists to catch when
 * it goes out of sync, so a divergence here surfacing as a failed
 * matcher result is the *intended* signal, not a problem with this
 * test.
 */
const DEFAULT_DUPLICATE_NULLIFIER_REGEX = /duplicate.*nullifier|nullifier.*duplicate/i
const TESTNET_DUPLICATE_NULLIFIER_REGEX = DEFAULT_DUPLICATE_NULLIFIER_REGEX

function matchDefault(err: unknown): boolean {
  const msg =
    err instanceof Error ? err.message : typeof err === "string" ? err : ""
  return DEFAULT_DUPLICATE_NULLIFIER_REGEX.test(msg)
}

function matchTestnet(err: unknown): boolean {
  const msg =
    err instanceof Error ? err.message : typeof err === "string" ? err : ""
  return TESTNET_DUPLICATE_NULLIFIER_REGEX.test(msg)
}

const FIVE_MINUTES = 5 * 60_000
const THIRTY_MINUTES = 30 * 60_000

// Default-skipped opt-in. The capture run submits two real testnet txs
// (setup + original) and waits for both to mine before forcing the
// rejection — ~3-5min wall-clock on testnet block time.
const skipFullCapture = (): boolean =>
  skipUnlessTestnet() || process.env.TESTNET_DUPLICATE_NULLIFIER_CAPTURE !== "1"

/** Poll node.getTxReceipt at 5s intervals until isMined() is true. */
async function pollUntilMined(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  node: any,
  txHash: TxHash,
  label: string,
  timeoutMs: number = 10 * 60_000,
  intervalMs: number = 5_000,
): Promise<void> {
  const t_start = Date.now()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let lastReceipt: any = undefined
  while (Date.now() - t_start < timeoutMs) {
    lastReceipt = await node.getTxReceipt(txHash)
    if (lastReceipt?.isMined?.()) {
      console.log(
        `[capture] ${label} mined in ${Date.now() - t_start}ms; ` +
          `block=${lastReceipt.blockNumber} status=${lastReceipt.status}`,
      )
      return
    }
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error(
    `[capture] ${label} did not mine within ${timeoutMs}ms. ` +
      `Last receipt: ${JSON.stringify(lastReceipt ?? null)}`,
  )
}

describe.skipIf(skipUnlessTestnet())(
  "duplicate-nullifier shape — testnet E2E",
  () => {
    let setup: TestnetSetupResult

    beforeAll(async () => {
      setup = await setupTestnet()
    }, FIVE_MINUTES)

    afterAll(async () => {
      await setup?.teardown()
    })

    it.skipIf(skipFullCapture())(
      "force the post-mine duplicate-nullifier rejection: send + wait for mine + proveCancel + submit cancel → capture err shape → write JSON",
      async () => {
        // Inject masterKeyProvider so proveCancel can derive ovsk/tsk.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ;(setup.wallet as any).masterKeyProvider = setup.masterKeyProvider

        const emptyPayload = new ExecutionPayload([], [], [], [])
        const sponsoredFee = { paymentMethod: setup.sponsoredFeePaymentMethod }

        // ─── Step 1: setup tx (init account) ─────────────────────────
        const setupSend = await setup.wallet.sendTx(emptyPayload, {
          from: setup.fromAddress,
          fee: sponsoredFee,
          wait: NO_WAIT,
        })
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const setupTxHash: TxHash = (setupSend as any).txHash
        console.log(`[capture] step 1: setup tx ${setupTxHash.toString()}`)
        await pollUntilMined(setup.wallet.node, setupTxHash, "setup")

        // ─── Step 2: send original cancellable tx and WAIT FOR MINE ──
        // Critical: we wait for the original to mine so the
        // tx_nullifier(tx_nonce) is now ON-CHAIN (not just in mempool).
        // This is what produces the post-mine rejection shape, which is
        // semantically distinct from the mempool replace-by-fee
        // rejection captured by the cancel/speedup race tests.
        const originalSend = await setup.wallet.sendTx(emptyPayload, {
          from: setup.fromAddress,
          fee: sponsoredFee,
          wait: NO_WAIT,
        })
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const originalTxHash: TxHash = (originalSend as any).txHash
        const originalTxHashStr = originalTxHash.toString()
        console.log(`[capture] step 2: original ${originalTxHashStr}`)
        await pollUntilMined(setup.wallet.node, originalTxHash, "original")

        // ─── Step 3: pre-build & pre-prove a cancel for the SAME nonce ─
        // wallet.proveCancel would short-circuit at the pre-mine
        // probe (receipt.isMined() === true → returns { skipped:
        // 'already-mined' }) — that's the correct production behavior
        // but it dodges the wire-shape we want to capture. Build the
        // cancel manually using the same private buildSendRequest path
        // the wallet uses internally, then submit it directly. The
        // node will reject because the tx_nullifier is already on
        // chain — that's the rejection shape this test pins.
        const persistedRecord: PendingTxRecord | undefined =
          await setup.wallet.pendingTxStore.get(originalTxHashStr)
        expect(persistedRecord).toBeDefined()
        const txNonce = persistedRecord!.txNonce

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const wallet = setup.wallet as any
        const feeOptions = await wallet.completeFeeOptions({
          from: setup.fromAddress,
          feePayer: emptyPayload.feePayer,
          gasSettings: undefined,
        })
        // Same payload + same nonce — produces the same
        // tx_nullifier(tx_nonce). Fee bump irrelevant: the rejection
        // is shape-driven by the on-chain nullifier presence.
        const { txRequest } = await wallet.buildSendRequest(
          emptyPayload,
          setup.fromAddress,
          feeOptions,
          txNonce,
        )
        // Manual PXE sync: proving outside `wallet.sendTx` owns its own sync.
        await setup.wallet.pxe.sync()
        const provedReplay = await proveTxWithProgress(
          setup.wallet.pxe,
          txRequest,
          wallet.scopesFrom(setup.fromAddress),
        )
        const replayTx = await provedReplay.toTx()
        const replayTxHash: TxHash = replayTx.getTxHash()
        const provenReplay = new ProvenTx(
          setup.wallet.node,
          replayTx,
          provedReplay.getOffchainEffects(),
          provedReplay.stats,
        )
        console.log(
          `[capture] step 3: replay tx proved with same nonce; ` +
            `txHash: ${replayTxHash.toString()}`,
        )

        // ─── Step 4: submit replay → expect rejection ────────────────
        let rejectionErr: unknown = null
        const t_submit = Date.now()
        try {
          await provenReplay.send({ wait: NO_WAIT })
          throw new Error(
            "[capture] UNEXPECTED: replay tx accepted into mempool. " +
              "Either the original was un-mined between probe + submit " +
              "(unlikely on testnet) or the wire shape changed.",
          )
        } catch (err) {
          rejectionErr = err
          console.log(
            `[capture] step 4: replay REJECTED in ${Date.now() - t_submit}ms`,
          )
        }

        // ─── Step 5: capture the shape, run matchers, write JSON ─────
        const errAsAny = rejectionErr as
          | (Error & { code?: unknown; cause?: unknown; name?: string })
          | undefined
        const captured = {
          capturedAt: new Date().toISOString(),
          isError: rejectionErr instanceof Error,
          name: errAsAny?.name,
          message: errAsAny?.message ?? String(rejectionErr),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          code: (errAsAny as any)?.code,
          // Cause chains can be deep; serialize at most 3 levels.
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          cause: serializeCause((errAsAny as any)?.cause, 3),
          originalTxHash: originalTxHashStr,
          replayTxHash: replayTxHash.toString(),
          matchers: {
            DEFAULT: matchDefault(rejectionErr),
            TESTNET: matchTestnet(rejectionErr),
          },
        }

        const outPath = resolve(
          process.cwd(),
          "test-results/testnet/duplicate-nullifier-shape.json",
        )
        mkdirSync(dirname(outPath), { recursive: true })
        writeFileSync(outPath, JSON.stringify(captured, null, 2) + "\n")
        console.log(`[capture] wrote captured shape → ${outPath}`)
        console.log(
          `[capture] captured message: ${JSON.stringify(captured.message)}`,
        )
        console.log(
          `[capture] matcher results: DEFAULT=${captured.matchers.DEFAULT}, ` +
            `TESTNET=${captured.matchers.TESTNET}`,
        )

        // ─── Soft assertion: surface matcher gap, don't fail the suite ─
        // Structural assertions (Error, non-empty message) DO fail the
        // suite if the wire shape is not even an Error — that's a real
        // regression. The matcher gap is logged loudly so the operator
        // sees it in the test output and updates error-shapes.ts.
        expect(captured.isError).toBe(true)
        expect(typeof captured.message).toBe("string")
        expect(captured.message.length).toBeGreaterThan(0)

        if (!captured.matchers.TESTNET) {
          console.warn(
            `[capture] WARNING: TESTNET_DUPLICATE_NULLIFIER_MATCHER returned ` +
              `false for the captured shape. TxLifecycleService.startRace ` +
              `will misclassify this rejection as 'submit-rejected-other' ` +
              `and skip the joint-state probe. Update ` +
              `packages/front-core/src/core/services/transactions/error-shapes.ts ` +
              `with the captured shape:\n  ${JSON.stringify(captured.message)}`,
          )
        } else {
          console.log(
            `[capture] matcher accepts the captured shape — error-shapes.ts ` +
              `is in sync with current testnet wire format.`,
          )
        }
      },
      THIRTY_MINUTES,
    )

    /**
     * If TESTNET_DUPLICATE_NULLIFIER_MATCHER returns false on the
     * captured err, the operator must update error-shapes.ts BEFORE
     * merging. The default regex is permissive but not exhaustive.
     */
  },
)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function serializeCause(cause: any, depth: number): unknown {
  if (cause === undefined) return undefined
  if (cause === null || depth <= 0) return null
  if (cause instanceof Error) {
    return {
      name: cause.name,
      message: cause.message,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      code: (cause as any).code,
      cause: serializeCause(cause.cause, depth - 1),
    }
  }
  if (typeof cause === "object") {
    // Plain objects (e.g. structured RPC error payloads) — preserve
    // their fields in the JSON output instead of collapsing to
    // "[object Object]" via String(). Best-effort: drop the entry if
    // it can't be serialized (cycles, non-JSON values).
    try {
      return JSON.parse(JSON.stringify(cause))
    } catch {
      return String(cause)
    }
  }
  return String(cause)
}
