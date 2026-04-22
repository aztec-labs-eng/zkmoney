/**
 * PgUserStore — Postgres-backed storage for user registrations.
 *
 * Three-table schema:
 *   users         — immutable identity anchored on tagging public key (tpk_m)
 *   l2_bindings   — per-rollup L2 address bindings
 *   name_bindings — mutable tag-to-user mapping (append-only history)
 *
 * All reads are async. Mutations use Postgres transactions for atomicity.
 */
import type { Pool } from "pg";
import type { IUserStore, TagRecord, TagResolution, OwnerRecord } from "./IUserStore.js";
export declare class PgUserStore implements IUserStore {
    private readonly pool;
    constructor(pool: Pool);
    getTagStatus(tag: string): Promise<TagRecord | undefined>;
    resolveTag(tag: string, rollupId: string): Promise<TagResolution | undefined>;
    hasTag(tag: string): Promise<boolean>;
    getByOwner(l2Address: string): Promise<OwnerRecord | undefined>;
    hasOwner(l2Address: string): Promise<boolean>;
    register(tag: string, taggingPublicKey: string, l2Address: string, rollupId: string, opts?: {
        spendingPublicKey?: string;
        viewingKeyNodeXpriv?: string;
        refundBasePublicKey?: string;
    }): Promise<void>;
    updateTag(oldTag: string, newTag: string, taggingPublicKey: string): Promise<void>;
    registerL2Address(taggingPublicKey: string, l2Address: string, rollupId: string): Promise<void>;
    getCount(): Promise<number>;
    close(): Promise<void>;
}
export default PgUserStore;
//# sourceMappingURL=PgUserStore.d.ts.map