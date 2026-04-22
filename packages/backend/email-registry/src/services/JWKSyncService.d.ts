import { EmailRegistryServer } from "./EmailRegistryServer.js";
import type { SendInteractionOptions } from "@aztec/aztec.js/contracts";
type SortedKeys = {
    newKeys: bigint[];
    expiredKeys: bigint[];
};
export declare class JWKSyncService {
    private emailRegistryServer;
    constructor(emailRegistryServer: EmailRegistryServer);
    syncJwkKeys(options?: SendInteractionOptions): Promise<{
        added: bigint[];
        removed: bigint[];
    }>;
    fetchKeysFromProviders(): Promise<bigint[]>;
    fetchKeysFromDb(): Promise<bigint[]>;
    categorizeKeys(providerKeys: bigint[], dbKeys: bigint[]): SortedKeys;
    private addKeysToContract;
    private removeKeysFromContract;
}
export {};
//# sourceMappingURL=JWKSyncService.d.ts.map