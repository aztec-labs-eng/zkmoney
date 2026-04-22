import { PublicKeyRegistry } from "@obsidion/sdk";
import RegistryStore from "../registryStore.js";
export class JWKSyncService {
    emailRegistryServer;
    constructor(emailRegistryServer) {
        this.emailRegistryServer = emailRegistryServer;
    }
    async syncJwkKeys(options) {
        // 1. Fetch the keys from the providers
        const providerJWKs = await this.fetchKeysFromProviders();
        console.log("providerJWKs", providerJWKs);
        // 2. Fetch the keys from the db
        const dbJWKs = await this.fetchKeysFromDb();
        console.log("dbJWKs", dbJWKs);
        // 3. Categorize the keys
        const { newKeys, expiredKeys } = this.categorizeKeys(providerJWKs, dbJWKs);
        console.log("newKeys", newKeys);
        console.log("expiredKeys", expiredKeys);
        // 4. Add the new keys to the contract
        await this.addKeysToContract(newKeys, options);
        // 5. Remove the expired keys from the contract
        await this.removeKeysFromContract(expiredKeys, options);
        return {
            added: newKeys,
            removed: expiredKeys,
        };
    }
    async fetchKeysFromProviders() {
        const publicKeyRegistry = new PublicKeyRegistry();
        const publicKeys = await publicKeyRegistry.getPublicKeys();
        return publicKeys
            .filter((key) => key.jwk_id != null)
            .map((key) => BigInt(key.jwk_id));
    }
    async fetchKeysFromDb() {
        const keysResult = await RegistryStore.getJwkIds(this.emailRegistryServer.networkId);
        if (keysResult.isErr()) {
            throw new Error(keysResult.error.message);
        }
        return keysResult.value.map((key) => key.id);
    }
    categorizeKeys(providerKeys, dbKeys) {
        const providerSet = new Set(providerKeys.map((k) => k.toString()));
        const dbSet = new Set(dbKeys.map((k) => k.toString()));
        const newKeys = providerKeys.filter((k) => !dbSet.has(k.toString()));
        const expiredKeys = dbKeys.filter((k) => !providerSet.has(k.toString()));
        return { newKeys, expiredKeys };
    }
    async addKeysToContract(keys, options) {
        if (keys.length === 0) {
            console.log("No keys to add to contract");
            return;
        }
        for (const key of keys) {
            const isValid = await this.emailRegistryServer.simulatePublicIsValidJwk(key);
            if (!isValid) {
                await this.emailRegistryServer.addJWK(key, options);
                const addResult = await RegistryStore.addJwkId(key, this.emailRegistryServer.networkId);
                if (addResult.isErr()) {
                    console.log("Error adding JWK ID to db:", addResult.error);
                }
            }
            else {
                console.log(`JWK ID already valid: ${key}`);
            }
        }
    }
    async removeKeysFromContract(keys, options) {
        if (keys.length === 0) {
            console.log("No keys to remove from contract");
            return;
        }
        for (const key of keys) {
            const isValid = await this.emailRegistryServer.simulatePublicIsValidJwk(key);
            if (isValid) {
                await this.emailRegistryServer.removeJWK(key, options);
                const removeResult = await RegistryStore.removeJwkId(key, this.emailRegistryServer.networkId);
                if (removeResult.isErr()) {
                    console.error("Error removing JWK ID from db:", removeResult.error);
                }
            }
            else {
                console.log(`JWK ID not valid: ${key}`);
            }
        }
    }
}
//# sourceMappingURL=JWKSyncService.js.map