/**
 * ENS CCIP-Read Gateway Server
 *
 * Resolves ENS wildcard queries (e.g. alice.zk.money) to fresh stealth
 * deposit addresses via EIP-3668 CCIP-Read.
 *
 * Endpoints:
 *   GET  /health                - Health check
 *   GET  /ccip/:sender/:data    - CCIP-Read resolution (returns signed stealth address)
 *   POST /register              - Register username → stealth key + L2 address
 *
 * Background:
 *   SweepPoller checks all generated addresses for ERC20 balances and triggers
 *   the bridge-relayer's /sweep-stealth when funded.
 */
import type { Express } from "express";
import { type GatewayConfig } from "./src/utils/config.js";
import { StealthAddressService } from "./src/services/StealthAddressService.js";
import { SigningService } from "./src/services/SigningService.js";
import { SweepPoller } from "./src/services/SweepPoller.js";
import type { IUserStore } from "./src/stores/IUserStore.js";
import { PgStealthAddressStore } from "./src/stores/PgStealthAddressStore.js";
export declare function createApp(config: GatewayConfig): {
    app: Express;
    userStore: IUserStore;
    stealthStore: PgStealthAddressStore;
    stealthService: StealthAddressService | null;
    signingService: SigningService | null;
    sweepPoller: SweepPoller | null;
    shutdown: () => Promise<void>;
};
export default createApp;
//# sourceMappingURL=app.d.ts.map