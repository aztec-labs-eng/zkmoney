/**
 * DeviceKeyStore — Postgres-backed storage for enrolled Ed25519 device keys.
 *
 * Each device registers via App Attest and enrolls an Ed25519 public key
 * bound to a sender hash (SHA256 of domain-separated address).
 * Server never sees raw addresses. All queries are scoped by network.
 */
import type { Pool } from "pg";
export interface DeviceKey {
    id: number;
    network: string;
    senderHash: string;
    appAttestKeyId: string;
    devicePublicKey: string;
    createdAt: Date;
    revokedAt: Date | null;
}
export declare class DeviceKeyStore {
    private readonly pool;
    private readonly network;
    constructor(pool: Pool, network: string);
    /**
     * Enroll a new device key for a sender hash.
     * Returns the deviceKeyId (row id) for future reference.
     */
    register(senderHash: string, appAttestKeyId: string, devicePublicKey: string): Promise<number>;
    /**
     * Look up a device key by its id (deviceKeyId).
     * Returns null if not found or belongs to a different network.
     */
    getById(deviceKeyId: number): Promise<DeviceKey | null>;
    /**
     * Check if an App Attest keyId is already enrolled on this network.
     */
    hasAttestKeyId(keyId: string): Promise<boolean>;
    /**
     * Revoke a device key by id.
     */
    revoke(deviceKeyId: number): Promise<void>;
}
//# sourceMappingURL=DeviceKeyStore.d.ts.map