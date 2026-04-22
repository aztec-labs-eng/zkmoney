/**
 * PgAppAttestStore — Postgres-backed storage for Apple App Attest keys.
 *
 * Attest keys are anchored on taggingPublicKey (the immutable user identity),
 * not on userId or l2Address. This allows device attestation to happen before
 * user registration (tag claim).
 */
export class PgAppAttestStore {
    pool;
    constructor(pool) {
        this.pool = pool;
    }
    async register(keyId, publicKey, taggingPublicKey) {
        await this.pool.query(`INSERT INTO app_attest_keys (key_id, tagging_public_key, public_key)
       VALUES ($1, $2, $3)
       ON CONFLICT (key_id)
       DO UPDATE SET public_key = EXCLUDED.public_key
       WHERE app_attest_keys.tagging_public_key = EXCLUDED.tagging_public_key`, [keyId, taggingPublicKey, publicKey]);
    }
    async getByKeyId(keyId) {
        const result = await this.pool.query(`SELECT public_key, tagging_public_key, counter, created_at
       FROM app_attest_keys
       WHERE key_id = $1`, [keyId]);
        if (result.rows.length === 0)
            return undefined;
        const row = result.rows[0];
        return {
            publicKey: row.public_key,
            taggingPublicKey: row.tagging_public_key,
            counter: row.counter,
            createdAt: new Date(row.created_at).getTime(),
        };
    }
    async hasKeyId(keyId) {
        const result = await this.pool.query(`SELECT 1 FROM app_attest_keys WHERE key_id = $1 LIMIT 1`, [keyId]);
        return result.rows.length > 0;
    }
    async hasTaggingKey(taggingPublicKey) {
        const result = await this.pool.query(`SELECT 1 FROM app_attest_keys WHERE tagging_public_key = $1 LIMIT 1`, [taggingPublicKey]);
        return result.rows.length > 0;
    }
    async updateCounter(keyId, counter) {
        const result = await this.pool.query(`UPDATE app_attest_keys SET counter = $2 WHERE key_id = $1`, [keyId, counter]);
        if (result.rowCount === 0) {
            throw new Error(`No record for keyId ${keyId}`);
        }
    }
}
//# sourceMappingURL=PgAppAttestStore.js.map