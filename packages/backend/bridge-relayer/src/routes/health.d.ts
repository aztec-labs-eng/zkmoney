import { Router } from "express";
import type { BridgeService } from "../BridgeService.js";
interface HealthRouterDeps {
    bridgeService: BridgeService;
}
export declare function createHealthRouter({ bridgeService }: HealthRouterDeps): Router;
export {};
//# sourceMappingURL=health.d.ts.map