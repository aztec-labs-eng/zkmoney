import { CompleteAddress, getContractClassFromArtifact, getContractInstanceFromInstantiationParams, } from "@aztec/stdlib/contract";
import { computeAddressSecret, deriveKeys, deriveMasterIncomingViewingSecretKey, } from "@aztec/stdlib/keys";
import { Fr } from "@aztec/aztec.js/fields";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { ContractService } from "@obsidion/contracts";
export const DEFAULT_ACCOUNT_SALT = new Fr(1n);
/**
 * Contract manager for ObsidionAccountAlpha.
 * Accepts an injected ContractArtifact and contractName, enabling the same
 * class to serve both production (WebAuthn) and test (K256) variants.
 * Uses ContractService for PXE registration.
 */
export class ObsidionAccountContractManager {
    contractService = ContractService.getInstance();
    contractRegistration = null;
    instance = null;
    completeAddress = null;
    secretKey;
    artifact;
    contractName;
    static async create(secretKey, options, register = false) {
        const manager = new ObsidionAccountContractManager(secretKey, options);
        await manager.getContractInstance();
        if (register) {
            manager.contractRegistration = manager
                .registerAccount()
                .catch((error) => {
                console.error("Error during account registration:", error);
            });
        }
        return manager;
    }
    static async createFromCompleteAddress(secretKey, completeAddress, options, register = false) {
        const manager = new ObsidionAccountContractManager(secretKey, options);
        manager.completeAddress = completeAddress;
        const contractClass = await getContractClassFromArtifact(manager.artifact);
        manager.instance = {
            version: 1,
            salt: DEFAULT_ACCOUNT_SALT,
            deployer: AztecAddress.ZERO,
            currentContractClassId: contractClass.id,
            originalContractClassId: contractClass.id,
            initializationHash: Fr.ZERO,
            publicKeys: completeAddress.publicKeys,
            address: completeAddress.address,
        };
        if (register) {
            manager.contractRegistration = manager
                .registerAccount()
                .catch((error) => {
                console.error("Error during account registration:", error);
            });
        }
        return manager;
    }
    constructor(secretKey, options) {
        this.secretKey = secretKey;
        this.artifact = options.artifact;
        this.contractName = options.contractName;
    }
    get address() {
        if (!this.instance) {
            throw new Error("Instance not yet computed. Call getContractInstance() first.");
        }
        return this.instance.address;
    }
    getContractArtifact() {
        return this.artifact;
    }
    async getContractInstance() {
        if (this.instance)
            return this.instance;
        this.instance = await getContractInstanceFromInstantiationParams(this.artifact, {
            salt: DEFAULT_ACCOUNT_SALT,
            publicKeys: (await deriveKeys(this.secretKey)).publicKeys,
        });
        return this.instance;
    }
    async getCompleteAddress() {
        if (this.completeAddress)
            return this.completeAddress;
        const instance = await this.getContractInstance();
        this.completeAddress = await CompleteAddress.fromSecretKeyAndInstance(this.secretKey, instance);
        return this.completeAddress;
    }
    async ensureContractRegistered() {
        if (this.contractRegistration) {
            await this.contractRegistration;
        }
    }
    async getEncryptionSecret() {
        return computeAddressSecret(await (await this.getCompleteAddress()).getPreaddress(), deriveMasterIncomingViewingSecretKey(this.secretKey));
    }
    async registerAccount() {
        const instance = await this.getContractInstance();
        await this.contractService.registerUserAccount(instance, this.secretKey, this.contractName);
    }
}
//# sourceMappingURL=ObsidionAccountContractManager.js.map