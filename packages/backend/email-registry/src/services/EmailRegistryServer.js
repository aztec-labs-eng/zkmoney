// Server-side admin operations for the Email Registry contract.
// Only the backend should instantiate this — handles deployment, JWK/AUD management.
import { BatchCall } from "@aztec/aztec.js/contracts";
import { DEFAULT_CONTRACTS, ServiceContractBase, processAud, } from "@obsidion/sdk";
export class EmailRegistryServer extends ServiceContractBase {
    networkId;
    constructor(wallet, admin, networkId, contractService) {
        super(DEFAULT_CONTRACTS.emailRegistry, wallet, undefined, admin, contractService);
        this.networkId = networkId;
    }
    async getEmailRegistry() {
        return (await this.getContract());
    }
    async simulatePublicIsValidJwk(jwkId) {
        const emailRegistry = await this.getEmailRegistry();
        const { result } = await emailRegistry.methods
            .is_valid_jwk(jwkId)
            .simulate({ from: this.getDeployer() });
        return result;
    }
    async addJWK(jwkId, options) {
        try {
            const emailRegistry = await this.getEmailRegistry();
            const sendOptions = await this.getSendOptions(this.getDeployer(), { sendOptions: options });
            await emailRegistry.withWallet(this.wallet).methods.add_jwk(jwkId).send(sendOptions);
            console.log("JWK added to contract", jwkId.toString());
        }
        catch (error) {
            console.error("Error adding JWK to contract:", error);
        }
    }
    async removeJWK(jwkId, options) {
        try {
            const emailRegistry = await this.getEmailRegistry();
            const sendOptions = await this.getSendOptions(this.getDeployer(), { sendOptions: options });
            await emailRegistry.withWallet(this.wallet).methods.remove_jwk(jwkId).send(sendOptions);
            console.log(`Removed JWK ID: ${jwkId.toString()}`);
        }
        catch (error) {
            console.error("Error removing JWK ID from contract:", error);
        }
    }
    async addAudToContract(aud, options) {
        console.log("addAudToContract...");
        const audHash = processAud(aud);
        const emailRegistry = await this.getEmailRegistry();
        try {
            const { result: isAudInContract } = await emailRegistry.methods
                .is_aud_allowed(BigInt(audHash))
                .simulate({ from: this.getDeployer() });
            if (isAudInContract) {
                console.log("Aud already in contract");
                return;
            }
            const sendOptions = await this.getSendOptions(this.getDeployer(), { sendOptions: options });
            await emailRegistry.methods.add_aud(BigInt(audHash)).send(sendOptions);
            console.log("Aud added to contract");
        }
        catch (error) {
            console.error("Error adding aud to contract:", error);
        }
    }
    async removeAudFromContract(aud, options) {
        const emailRegistry = await this.getEmailRegistry();
        const audHash = processAud(aud);
        try {
            const sendOptions = await this.getSendOptions(this.getDeployer(), { sendOptions: options });
            await emailRegistry.methods.remove_aud(BigInt(audHash)).send(sendOptions);
            console.log("Aud removed from contract");
        }
        catch (error) {
            console.error("Error removing aud from contract:", error);
        }
    }
    async deployEmailRegistry(options) {
        const sendOptions = await this.getSendOptions(this.getDeployer(), { sendOptions: options });
        const contract = (await this.deployContract([this.getDeployer()], sendOptions));
        return contract;
    }
    async deployEmailRegistryAndInitialize(aud, options) {
        console.log("Deploying and initializing Email Registry contract...");
        const emailRegistry = await this.deployEmailRegistry(options);
        console.log("Adding audience to contract...");
        await this.addAudToContract(aud, options);
        return emailRegistry;
    }
    async batchAddAudsAndJWKs(auds, jwkIds, options) {
        const emailRegistry = await this.getEmailRegistry();
        const sendOptions = await this.getSendOptions(this.getDeployer(), { sendOptions: options });
        const calls = [
            ...auds.map((aud) => emailRegistry.methods.add_aud(BigInt(processAud(aud)))),
            ...jwkIds.map((id) => emailRegistry.methods.add_jwk(id)),
        ];
        if (calls.length === 0) {
            console.log("No AUDs or JWKs to add");
            return;
        }
        // Aztec account entrypoint allows max 5 function calls per tx (including fee payment).
        // So we can fit at most 4 calls per batch.
        const MAX_CALLS_PER_BATCH = 4;
        console.log(`Batch adding ${auds.length} AUDs and ${jwkIds.length} JWKs...`);
        for (let i = 0; i < calls.length; i += MAX_CALLS_PER_BATCH) {
            const chunk = calls.slice(i, i + MAX_CALLS_PER_BATCH);
            console.log(`  Sending batch ${Math.floor(i / MAX_CALLS_PER_BATCH) + 1} (${chunk.length} calls)...`);
            await new BatchCall(this.wallet, chunk).send(sendOptions);
        }
        console.log("Batch add complete");
    }
}
//# sourceMappingURL=EmailRegistryServer.js.map