/**
 * Bridge Relayer Server
 *
 * Endpoints:
 *   GET  /health              - Health check
 *   GET  /balance/:eoaAddress - ERC20 balance of deposit EOA
 *   POST /sweep               - Queue stealth CREATE2 sweep+claim job, returns jobId
 *   GET  /sweep/:jobId        - Poll sweep job status
 *   POST /withdraw            - Queue L2→L1 withdrawal job, returns jobId
 *   GET  /withdraw/:jobId     - Poll withdrawal job status
 *
 * Environment Variables:
 *   RELAYER_PRIVATE_KEY - Relayer L1 private key (required)
 *   PORTAL_ADDRESS      - ObsidionTokenPortal address (required)
 *   L1_TOKEN_ADDRESS    - L1 ERC20 token address (required)
 *   DATABASE_URL        - Postgres connection string (required, or PG* fallback vars)
 *   L1_RPC_URL          - L1 RPC URL (default: http://localhost:8545)
 *   AZTEC_NODE_URL      - Aztec node URL (default: http://localhost:8080)
 *   L1_CHAIN_ID         - L1 chain ID as bigint string (default: 31337)
 *   PORT                - Server port (default: 3457)
 *   IS_SANDBOX          - "true" for sandbox mode, "false" for testnet (default: true)
 */
import type { Express } from "express";
import { JobQueue } from "./src/JobQueue.js";
import { BridgeService } from "./src/BridgeService.js";
import type { IRelayerStore } from "./src/db/IRelayerStore.js";
/**
 * Create and configure the Express application.
 *
 * Accepts an already-initialized BridgeService and IRelayerStore so that tests
 * can inject pre-configured instances without triggering env-var checks.
 */
export declare function createApp(bridgeService: BridgeService, store: IRelayerStore, sweepQueue?: JobQueue, withdrawQueue?: JobQueue, feePaymentMethod?: any): Express;
export default createApp;
//# sourceMappingURL=app.d.ts.map