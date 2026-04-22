/**
 * In-memory implementation of IRelayerStore.
 *
 * Intended for use in unit tests that do not need a running Postgres instance.
 * All methods return Promises so the interface is identical to PgRelayerStore.
 *
 * NOT suitable for production — state is lost on process restart.
 */
import type { Address } from "viem";
import type { IRelayerStore } from "./db/IRelayerStore.js";
import type { UserRegistration } from "./types.js";
import type { Job } from "./JobQueue.js";
export declare class RelayerState implements IRelayerStore {
    private readonly users;
    private readonly jobs;
    registerUser(user: UserRegistration): Promise<void>;
    getUser(eoaAddress: Address): Promise<UserRegistration | undefined>;
    listUsers(): Promise<UserRegistration[]>;
    addJob(job: Job): Promise<void>;
    updateJob(id: string, updates: Partial<Job>): Promise<void>;
    getJob(id: string): Promise<Job | undefined>;
    findActiveWithdrawJob(l2TxHash: string): Promise<Job | undefined>;
    listJobs(): Promise<Job[]>;
    close(): Promise<void>;
}
//# sourceMappingURL=RelayerState.d.ts.map