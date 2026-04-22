/**
 * PgAppAttestStore — Postgres-backed storage for Apple App Attest keys.
 *
 * Attest keys are anchored on taggingPublicKey (the immutable user identity),
 * not on userId or l2Address. This allows device attestation to happen before
 * user registration (tag claim).
 */
import type { Pool } from "pg";
export interface AttestRecord {
    publicKey: string;
    taggingPublicKey: string;
    counter: number;
    createdAt: number;
}
export declare class PgAppAttestStore {
    private readonly pool;
    constructor(pool: Pool);
    register(keyId: string, publicKey: string, taggingPublicKey: string): Promise<void>;
    getByKeyId(keyId: string): Promise<AttestRecord | undefined>;
    hasKeyId(keyId: string): Promise<boolean>;
    hasTaggingKey(taggingPublicKey: string): Promise<boolean>;
    updateCounter(keyId: string, counter: number): Promise<void>;
}
//# sourceMappingURL=PgAppAttestStore.d.ts.map