import { ObsidionAccountEntrypoint, } from "./ObsidionAccountEntrypoint.js";
import { Fr } from "@aztec/aztec.js/fields";
import { computeAuthWitMessageHash, } from "@aztec/aztec.js/authorization";
/**
 * Alpha account implementation.
 * Non-modular: no module dispatch, no recovery, no delegation.
 * Signature verification is inline in the contract.
 */
export class ObsidionAccount {
    completeAddress;
    manager;
    checkInitialized;
    entrypoint;
    currentAuthProvider;
    chainId;
    version;
    isInitializedCache = null;
    constructor(completeAddress, manager, authProvider, nodeInfo, checkInitialized) {
        this.completeAddress = completeAddress;
        this.manager = manager;
        this.checkInitialized = checkInitialized;
        this.chainId = new Fr(nodeInfo.l1ChainId);
        this.version = new Fr(nodeInfo.rollupVersion);
        this.currentAuthProvider = authProvider;
        this.entrypoint = new ObsidionAccountEntrypoint(completeAddress.address, this.currentAuthProvider, nodeInfo.l1ChainId, nodeInfo.rollupVersion);
    }
    getChainId() {
        return this.chainId;
    }
    getVersion() {
        return this.version;
    }
    async getEncryptionSecret() {
        return await this.manager.getEncryptionSecret();
    }
    getCompleteAddress() {
        return this.completeAddress;
    }
    getAddress() {
        return this.completeAddress.address;
    }
    wrapExecutionPayload(exec, chainInfo, options) {
        return this.entrypoint.wrapExecutionPayload(exec, chainInfo, options);
    }
    async getIsInitialized() {
        if (this.isInitializedCache === true) {
            return true;
        }
        if (this.checkInitialized) {
            this.isInitializedCache = await this.checkInitialized(this.getAddress());
            return this.isInitializedCache;
        }
        return this.isInitializedCache ?? false;
    }
    createTxExecutionRequest(exec, gasSettings, chainInfo, options) {
        return (async () => {
            await this.manager.ensureContractRegistered();
            const isInitialized = await this.getIsInitialized();
            const isSetup = !isInitialized;
            let setupParams;
            if (isSetup) {
                const [pubkeyX, pubkeyY] = await this.currentAuthProvider.getPubkeys();
                setupParams = { pubkeyX, pubkeyY };
            }
            return this.entrypoint.createTxExecutionRequest(exec, gasSettings, chainInfo, {
                ...options,
                isSetup,
                setupParams,
            });
        })();
    }
    async createAuthWit(messageHashOrIntent) {
        let messageHash;
        if (Buffer.isBuffer(messageHashOrIntent)) {
            messageHash = Fr.fromBuffer(messageHashOrIntent);
        }
        else if (messageHashOrIntent instanceof Fr) {
            messageHash = messageHashOrIntent;
        }
        else {
            messageHash = await this.getMessageHash(messageHashOrIntent);
        }
        return this.currentAuthProvider.createAuthWit(messageHash);
    }
    getMessageHash(intent) {
        const chainId = this.getChainId();
        const version = this.getVersion();
        return computeAuthWitMessageHash(intent, { chainId, version });
    }
    getAuthProvider() {
        return this.currentAuthProvider;
    }
    async getContractInstance() {
        return this.manager.getContractInstance();
    }
    setAuthProvider(authProvider) {
        this.currentAuthProvider = authProvider;
        this.entrypoint.setAuthProvider(authProvider);
    }
}
//# sourceMappingURL=ObsidionAccount.js.map