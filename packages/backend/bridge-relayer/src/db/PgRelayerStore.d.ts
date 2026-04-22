/**
 * PgRelayerStore — Postgres-backed implementation of IRelayerStore.
 *
 * Schema (from migration 001_create_jobs_and_registrations.sql):
 *   relayer_jobs       — persisted job queue entries
 *   user_registrations — deposit EOA -> Aztec recipient mappings
 *
 * Design notes:
 * - EOA addresses are stored and looked up as lowercase to guarantee
 *   case-insensitive lookups at the storage boundary.
 * - `params` and `result` columns are JSONB. Because JSON.stringify throws on
 *   native bigint, we use serializeJson/deserializeJson helpers that convert
 *   bigint ↔ string with a tagged wrapper so precision is never lost.
 * - AztecAddress is stored as its hex string representation and reconstructed
 *   on read via AztecAddress.fromString().
 */
import type { Pool } from "pg";
import type { Address } from "viem";
import type { IRelayerStore } from "./IRelayerStore.js";
import type { UserRegistration } from "../types.js";
import type { Job } from "../JobQueue.js";
export declare class PgRelayerStore implements IRelayerStore {
    private readonly pool;
    constructor(pool: Pool);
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
//# sourceMappingURL=PgRelayerStore.d.ts.map