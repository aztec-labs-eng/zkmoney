/**
 * Unit tests for createWithdrawWorker (src/jobWorkers.ts).
 *
 * Happy path is already exercised indirectly by recoverIncompleteJobs.test.ts.
 * This file isolates the error-translation contract that a prior
 * `AlreadyConsumedError` from L1Withdrawer becomes a soft success (no txHash),
 * while every other error must rethrow.
 */
export {};
//# sourceMappingURL=jobWorkers.test.d.ts.map