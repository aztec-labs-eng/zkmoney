import type { ContractService } from "@obsidion/sdk";
import type { ObsidionWalletBackend } from "@obsidion/sdk/backend";
import type { Response } from "express";
import type { Job } from "./JobQueue";
export declare function registerContracts(contractService: ContractService, wallet: ObsidionWalletBackend): Promise<void>;
/**
 * Wrap a promise with a hard timeout that rejects with a labeled error.
 * Mirrors the helper in SweepManager — duplicated to avoid a cross-package
 * import for one tiny utility.
 */
export declare function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T>;
export declare function jobResponse(job: Job): {
    error?: any;
    result?: any;
    phase?: any;
    jobId: any;
    status: any;
};
/**
 * Send a standardized error response.
 *
 * For 4xx (client errors) the `details` field is included when provided so
 * the caller can understand what was wrong with their input. For 5xx (server
 * errors) only a generic message is sent — never stack traces, SQL errors,
 * or Aztec SDK internals.
 */
export declare function sendError(res: Response, status: number, message: string, details?: unknown): void;
//# sourceMappingURL=utils.d.ts.map