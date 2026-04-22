/**
 * Withdraw Route
 *
 * POST /    — Queue an L2→L1 withdrawal finalization, returns jobId
 * GET  /:jobId — Poll withdrawal job status
 *
 * Mounted at /withdraw in app.ts.
 */
import { Router } from "express";
import { JobQueue } from "../JobQueue.js";
import type { BridgeService } from "../BridgeService.js";
import type { IRelayerStore } from "../db/IRelayerStore.js";
export interface WithdrawRouterDeps {
    store: IRelayerStore;
    bridgeService: BridgeService;
    withdrawQueue: JobQueue;
}
export declare function createWithdrawRouter({ store, bridgeService, withdrawQueue }: WithdrawRouterDeps): Router;
//# sourceMappingURL=withdraw.d.ts.map