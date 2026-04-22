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
import { Router } from "express";
import type { IStealthAddressStore } from "../stores/IStealthAddressStore.js";
import type { GatewayConfig } from "../utils/config.js";
export declare function createDepositStatusRouter(config: GatewayConfig, stealthStore: IStealthAddressStore): Router;
//# sourceMappingURL=depositStatus.d.ts.map