/**
 * Testnet E2E: profile gate counts for `entrypoint_cancel` versus a
 * comparable regular `entrypoint` tx of the same payload.
 *
 * Answers: "how many gates does the cancel tx consume?" — both totals
 * and the per-circuit breakdown (entrypoint, kernel inner/tail, etc.).
 * Pinned numbers go to `test-results/testnet/cancel-tx-gates.json` so
 * regressions show up in diffs and the operator has a baseline to
 * compare against after Noir / kernel / SDK changes.
 *
 * **Manual / pre-merge gate.** Skipped under `TESTNET_SKIP=1`. Opt-in
 * via `TESTNET_GATES=1` — the run still requires a setup tx (~60s
 * wait) so the account is initialized before `entrypoint_cancel`'s
 * `assert_is_initialized_private` constraint runs during profile.
 *
 * Run:
 *   TESTNET_GATES=1 OXIDE_MANIFEST_URL=<oxide staging.v4.json> OXIDE_PORTAL=<portal> \
 *     pnpm --prefix packages/sdk vitest run \
 *     test/testnet/cancel-tx-gates.testnet.test.ts
 */
import { describe, it, beforeAll, afterAll, expect } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { ExecutionPayload, TxHash } from "@aztec/stdlib/tx"
import { NO_WAIT } from "@aztec/aztec.js/contracts"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"

import { setupTestnet, skipUnlessTestnet } from "./setupTestnet.js"
import type { TestnetSetupResult } from "./setupTestnet.js"
import { buildCancelTxRequest } from "../../src/obsidion/cancel/buildCancelTxRequest.js"

const FIVE_MINUTES = 5 * 60_000
const TWENTY_MINUTES = 20 * 60_000

const skipFullGates = (): boolean =>
  skipUnlessTestnet() || process.env.TESTNET_GATES !== "1"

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
        `[gates] ${label} mined in ${Date.now() - t_start}ms; ` +
          `block=${lastReceipt.blockNumber}`,
      )
      return
    }
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error(`[gates] ${label} did not mine within ${timeoutMs}ms`)
}

/**
 * Run pxe.profileTx + render an aligned table to stdout. Inlined here
 * (rather than reusing test/utils/profiler.ts) because that helper
 * passes a stale `scopes: "ALL_SCOPES"` literal that recent PXE
 * versions reject with `TypeError: scopes.filter is not a function`.
 * Pass `scopes` as an array — the txRequest's origin is sufficient.
 */
async function profileAndPrint(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pxe: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  txRequest: any,
  label: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<{ executionSteps: any[] }> {
  const result = await pxe.profileTx(txRequest, {
    profileMode: "gates",
    skipProofGeneration: true,
    scopes: [txRequest.origin],
  })

  let total = 0
  console.log("\n" + "=".repeat(80))
  console.log(`EXECUTION PROFILE: ${label}`)
  console.log("=".repeat(80))
  console.log("┌─────┬──────────────────────────────────────┬─────────────┐")
  console.log("│ ID  │ Method                               │ Gate Count  │")
  console.log("├─────┼──────────────────────────────────────┼─────────────┤")
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  result.executionSteps.forEach((step: any, i: number) => {
    const gates = step.gateCount ?? 0
    total += gates
    console.log(
      `│ ${(i + 1).toString().padStart(3)} │ ${(step.functionName as string).padEnd(36)} │ ` +
        `${gates.toString().padStart(11)} │`,
    )
  })
  console.log("├─────┼──────────────────────────────────────┼─────────────┤")
  console.log(`│     │ TOTAL                                │ ${total.toString().padStart(11)} │`)
  console.log("└─────┴──────────────────────────────────────┴─────────────┘\n")
  return result
}

interface ProfileSummary {
  label: string
  totalGates: number
  largestStep: { method: string; gateCount: number } | null
  steps: { method: string; gateCount: number }[]
}

function summarize(
  label: string,
  steps: { functionName: string; gateCount?: number }[],
): ProfileSummary {
  const normalized = steps.map((s) => ({
    method: s.functionName,
    gateCount: s.gateCount ?? 0,
  }))
  const totalGates = normalized.reduce((sum, s) => sum + s.gateCount, 0)
  const largestStep =
    normalized.length === 0
      ? null
      : normalized.reduce((max, s) => (s.gateCount > max.gateCount ? s : max), normalized[0])
  return { label, totalGates, largestStep, steps: normalized }
}

describe.skipIf(skipUnlessTestnet())(
  "cancel-tx gate profile — testnet E2E",
  () => {
    let setup: TestnetSetupResult

    beforeAll(async () => {
      setup = await setupTestnet()
    }, FIVE_MINUTES)

    afterAll(async () => {
      await setup?.teardown()
    })

    it.skipIf(skipFullGates())(
      "profile entrypoint_cancel vs regular entrypoint (empty payload) and pin gate counts",
      async () => {
        const emptyPayload = new ExecutionPayload([], [], [], [])
        const sponsoredFee = { paymentMethod: setup.sponsoredFeePaymentMethod }

        // ─── Step 1: setup tx — entrypoint_cancel needs init ─────────
        // The cancel circuit calls `assert_is_initialized_private`; PXE
        // profile mode runs the constraint during simulation even with
        // skipProofGeneration: true. Wait for the init nullifier to
        // land so the constraint passes.
        const setupSend = await setup.wallet.sendTx(emptyPayload, {
          from: setup.fromAddress,
          fee: sponsoredFee,
          wait: NO_WAIT,
        })
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const setupTxHash: TxHash = (setupSend as any).txHash
        console.log(`[gates] step 1: setup tx ${setupTxHash.toString()}`)
        await pollUntilMined(setup.wallet.node, setupTxHash, "setup")

        // ─── Step 2: build the regular entrypoint baseline ───────────
        // Reach into private buildSendRequest — same path the wallet's
        // own sendTx uses, so the gate count matches what real users
        // pay on a regular send.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const wallet = setup.wallet as any
        const feeOptions = await wallet.completeFeeOptions({
          from: setup.fromAddress,
          feePayer: emptyPayload.feePayer,
          gasSettings: undefined,
        })
        const baselineNonce = Fr.random()
        const { txRequest: baselineRequest } = await wallet.buildSendRequest(
          emptyPayload,
          setup.fromAddress,
          feeOptions,
          baselineNonce,
        )

        const baselineProfile = await profileAndPrint(
          setup.wallet.pxe,
          baselineRequest,
          "entrypoint (empty payload)",
        )

        // ─── Step 3: build the cancel txRequest ──────────────────────
        // Mirrors what wallet.proveCancel builds internally — same
        // ovsk/tsk derivation, same fee path. The fee bumps are
        // irrelevant for gate count (gates depend on circuit shape,
        // not values), so reuse the baseline feeOptions verbatim.
        const ovsk = await setup.masterKeyProvider.getOvsk()
        const tsk = await setup.masterKeyProvider.getTsk()
        const chainInfo = await wallet.getChainInfo()
        const cancelNonce = Fr.random()
        const cancelRequest = await buildCancelTxRequest({
          from: setup.fromAddress,
          txNonce: cancelNonce,
          fee: feeOptions,
          masterKey: { ovsk, tsk },
          chainInfo,
        })

        const cancelProfile = await profileAndPrint(
          setup.wallet.pxe,
          cancelRequest,
          "entrypoint_cancel",
        )

        // ─── Step 4: summarize + write JSON ──────────────────────────
        const baseline = summarize(
          "entrypoint (empty payload)",
          baselineProfile.executionSteps,
        )
        const cancel = summarize("entrypoint_cancel", cancelProfile.executionSteps)
        const deltaTotal = cancel.totalGates - baseline.totalGates
        const deltaPct = baseline.totalGates
          ? Math.round((deltaTotal / baseline.totalGates) * 10000) / 100
          : null

        const captured = {
          capturedAt: new Date().toISOString(),
          network: "testnet",
          baseline,
          cancel,
          delta: {
            totalGates: deltaTotal,
            percent: deltaPct,
          },
        }

        const outPath = resolve(
          process.cwd(),
          "test-results/testnet/cancel-tx-gates.json",
        )
        mkdirSync(dirname(outPath), { recursive: true })
        writeFileSync(outPath, JSON.stringify(captured, null, 2) + "\n")

        console.log(`\n[gates] === SUMMARY ===`)
        console.log(`[gates] entrypoint baseline  : ${baseline.totalGates} gates ` +
          `(largest=${baseline.largestStep?.method}@${baseline.largestStep?.gateCount})`)
        console.log(`[gates] entrypoint_cancel    : ${cancel.totalGates} gates ` +
          `(largest=${cancel.largestStep?.method}@${cancel.largestStep?.gateCount})`)
        console.log(
          `[gates] delta                : ${deltaTotal >= 0 ? "+" : ""}${deltaTotal} gates ` +
            `(${deltaPct !== null ? (deltaPct >= 0 ? "+" : "") + deltaPct + "%" : "n/a"})`,
        )
        console.log(`[gates] wrote → ${outPath}\n`)

        // Sanity: both profiles ran and produced steps.
        expect(baseline.totalGates).toBeGreaterThan(0)
        expect(cancel.totalGates).toBeGreaterThan(0)
        expect(baseline.steps.length).toBeGreaterThan(0)
        expect(cancel.steps.length).toBeGreaterThan(0)
      },
      TWENTY_MINUTES,
    )
  },
)
