/**
 * Startup recovery — re-enqueue any jobs that were in-flight when the
 * process last exited. Running jobs are reset to pending since their
 * work was not completed.
 */
import { createLogger } from "@aztec/foundation/log";
import type { JobQueue } from "./JobQueue.js";
import type { BridgeService } from "./BridgeService.js";
import type { IRelayerStore } from "./db/IRelayerStore.js";
export declare function recoverIncompleteJobs(store: IRelayerStore, sweepQueue: JobQueue, withdrawQueue: JobQueue, bridgeService: BridgeService, feePaymentMethod: any, logger: ReturnType<typeof createLogger>): Promise<void>;
//# sourceMappingURL=recoverIncompleteJobs.d.ts.map