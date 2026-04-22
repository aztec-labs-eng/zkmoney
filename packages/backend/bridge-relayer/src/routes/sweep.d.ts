import { Router } from "express";
import { JobQueue } from "../JobQueue.js";
import type { BridgeService } from "../BridgeService.js";
import type { IRelayerStore } from "../db/IRelayerStore.js";
export interface SweepRouterDeps {
    store: IRelayerStore;
    bridgeService: BridgeService;
    sweepQueue: JobQueue;
    feePaymentMethod?: any;
}
export declare function createSweepRouter(deps: SweepRouterDeps): Router;
//# sourceMappingURL=sweep.d.ts.map