import { Result } from "neverthrow";
type JwkId = {
    id: bigint;
    lastUpdated: number;
};
interface SubHashMapping {
    emailHash: string;
    subHash: string;
    timestamp: number;
}
export type RegistryStoreError = {
    code: "DATABASE_ERROR" | "NOT_FOUND" | "VALIDATION_ERROR";
    message: string;
    cause?: unknown;
};
declare class RegistryStore {
    static addJwkId(jwkId: bigint, networkId: string): Promise<Result<void, RegistryStoreError>>;
    static removeJwkId(jwkId: bigint, networkId: string): Promise<Result<void, RegistryStoreError>>;
    static getJwkIds(networkId: string): Promise<Result<JwkId[], RegistryStoreError>>;
    static addSubHashMapping(emailHash: string, subHash: string, networkId: string): Promise<Result<void, RegistryStoreError>>;
    static getSubHashMapping(emailHash: string | number | bigint, networkId: string): Promise<Result<SubHashMapping | undefined, RegistryStoreError>>;
    static hasEmailHash(emailHash: string | number | bigint, networkId: string): Promise<Result<boolean, RegistryStoreError>>;
}
export default RegistryStore;
//# sourceMappingURL=registryStore.d.ts.map