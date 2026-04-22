/**
 * POST /transfer — Sender announces a transfer (Ed25519-signed)
 * GET /transfers/:recipientHash — Receiver polls for new senders (cursor-based)
 */
import { Router } from "express";
import type { DeviceKeyStore } from "../stores/DeviceKeyStore.js";
export interface TransfersRouterOptions {
    rateLimit?: boolean;
}
export declare function createTransfersRouter(deviceKeyStore: DeviceKeyStore, network: string, options?: TransfersRouterOptions): Router;
//# sourceMappingURL=transfers.d.ts.map