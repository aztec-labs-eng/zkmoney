// FROZEN — Obsidion deposit (L1→L2 stealth-bridge) role. Part of the
// Obsidion-side deposit infrastructure, frozen for the live-deployment
// integration: the deposit path is subsumed by oxide-native relayer/SIPA infra
// and rewires in a follow-up, so it is intentionally NOT extended or
// dev-configured here — no behavior change (DESIGN.md §2.4). ens-gateway's L2
// tag / XMTP / App-Attest roles are unaffected and remain live.

/**
 * Deposit Status Endpoint
 *
 * GET /deposit-status/:depositAddress
 *
 * Returns the unified bridge phase for a stealth deposit. The mobile client
 * polls this after the L1 tx confirms so the user can watch the sweep → claim
 * flow finish.
 *
 * Phases:
 *   - "detecting" — SweepPoller hasn't seen funds yet, OR the relayer forgot
 *                   the job (404) and the reconcile loop will re-trigger the
 *                   sweep shortly
 *   - "sweeping"  — relayer is deploying the StealthDeposit contract
 *   - "claiming"  — L1 done, waiting for L1→L2 message + L2 claim
 *   - "stalled"   — relayer is unreachable, returned a non-2xx, OR the
 *                   relayer job itself failed transiently and the gateway's
 *                   reconcile loop is about to retry it. Non-terminal — the
 *                   reconcile loop will either recover or eventually exhaust
 *                   retries and mark the record failed.
 *   - "done"      — sweep + claim complete
 *   - "failed"    — the gateway exhausted its retry budget (MAX_RETRIES).
 *                   Terminal. A transient relayer-job failure on its own is
 *                   NOT terminal — it is reported as "stalled" so the client
 *                   keeps polling through the gateway's own retry loop.
 *
 * This endpoint never returns a 5xx for an in-progress deposit. The mobile
 * client treats 5xx as a transport error and stops updating the UI, so we
 * always respond 200 with an in-band phase instead.
 *
 * Public endpoint: only returns the deposit address, phase, and tx hashes —
 * nothing private. Anyone who already knows the (unlinkable) deposit address
 * can poll, which matches SweepPoller's existing assumptions.
 */

import { Router, type Request, type Response } from "express"

import type { IStealthAddressStore } from "../stores/IStealthAddressStore.js"
import type { GatewayConfig } from "../utils/config.js"
import { validateRequest } from "../middleware/validation.js"
import {
  depositStatusParamsSchema,
  type DepositStatusParams,
} from "../validation/depositStatusSchema.js"

interface RelayerJob {
  status?: string
  phase?: string
  result?: { sweepTxHash?: string; claimTxHash?: string; amount?: string }
  error?: string
}

export function createDepositStatusRouter(config: GatewayConfig, stealthStore: IStealthAddressStore): Router {
  const router = Router()

  router.get(
    "/:depositAddress",
    validateRequest(depositStatusParamsSchema, "params"),
    async (req: Request<DepositStatusParams>, res: Response) => {
      try {
        const { depositAddress } = req.params

        const record = await stealthStore.getAddress(depositAddress as `0x${string}`)
        if (!record) {
          res.status(404).json({ error: "Unknown deposit address" })
          return
        }

        // Funding metadata is captured by SweepPoller's getLogs scan when
        // it first sees balance > 0. Surface it in every response so the
        // mobile client can patch its local DepositRecord regardless of
        // which lifecycle branch the deposit is currently in.
        const fundingFields = {
          ...(record.fundingTxHash ? { fundingTxHash: record.fundingTxHash } : {}),
          ...(record.fundingFromAddress ? { fundingFromAddress: record.fundingFromAddress } : {}),
          ...(record.fundingAmount ? { fundingAmount: record.fundingAmount } : {}),
        }

        // Terminal failed state from the gateway side (retries exhausted).
        if (record.status === "failed") {
          res.json({
            depositAddress: record.depositAddress,
            phase: "failed",
            error: "Bridge retries exhausted",
            ...(record.sweepJobId ? { jobId: record.sweepJobId } : {}),
            ...fundingFields,
          })
          return
        }

        if (record.status === "swept" && !record.sweepJobId) {
          res.json({
            depositAddress: record.depositAddress,
            phase: "done",
            ...fundingFields,
          })
          return
        }

        // Pre-sweep: SweepPoller may have updated record.status to "sweeping"
        // and stored a jobId, or it may still be "pending" because no funds
        // have been detected yet on L1.
        if (!record.sweepJobId) {
          res.json({
            depositAddress: record.depositAddress,
            phase: "detecting",
            ...fundingFields,
          })
          return
        }

        // Proxy the relayer's job status and translate to user phases.
        let job: RelayerJob
        try {
          const r = await fetch(`${config.relayerUrl}/sweep/${record.sweepJobId}`, {
            headers: config.relayerHeaders ?? {},
          })
          if (r.status === 404) {
            // Relayer forgot the job (probably restarted). The reconcile loop
            // will reset this record back to pending and re-trigger shortly —
            // tell the client we're back in detection.
            res.json({
              depositAddress: record.depositAddress,
              jobId: record.sweepJobId,
              phase: "detecting",
              ...fundingFields,
            })
            return
          }
          if (!r.ok) {
            // Relayer is up but returned an error. Stalled, not failed.
            res.json({
              depositAddress: record.depositAddress,
              jobId: record.sweepJobId,
              phase: "stalled",
              error: `Relayer returned ${r.status}`,
              ...fundingFields,
            })
            return
          }
          job = (await r.json()) as RelayerJob
        } catch (err) {
          // Network error / connection refused. Stalled, not failed.
          res.json({
            depositAddress: record.depositAddress,
            jobId: record.sweepJobId,
            phase: "stalled",
            error: `Failed to reach relayer: ${err instanceof Error ? err.message : String(err)}`,
            ...fundingFields,
          })
          return
        }

        let phase: "sweeping" | "claiming" | "done" | "stalled"
        if (job.status === "done") {
          phase = "done"
        } else if (job.status === "failed") {
          // Transient relayer failure. The gateway's reconcile loop will
          // reset this record and trigger a fresh sweep (up to MAX_RETRIES).
          // Only the gateway-side retry-exhaustion path — handled at the
          // top of this handler via `record.status === "failed"` — produces
          // a truly terminal "failed". Report "stalled" here so the mobile
          // client keeps polling and sees the eventual recovery instead of
          // locking its UI on a transient error.
          phase = "stalled"
        } else if (job.phase === "claiming") {
          phase = "claiming"
        } else {
          phase = "sweeping"
        }

        res.json({
          depositAddress: record.depositAddress,
          jobId: record.sweepJobId,
          phase,
          ...(job.result?.sweepTxHash ? { sweepTxHash: job.result.sweepTxHash } : {}),
          ...(job.result?.claimTxHash ? { claimTxHash: job.result.claimTxHash } : {}),
          ...(job.result?.amount ? { amount: job.result.amount } : {}),
          ...(job.error ? { error: job.error } : {}),
          ...fundingFields,
        })
      } catch (err) {
        console.error("[GET /deposit-status/:depositAddress] error:", err)
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  return router
}
