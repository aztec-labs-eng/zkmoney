import { DEFAULT_CONTRACTS } from "@obsidion/contracts";
import { ServiceContractBase } from "./ServiceBase.js";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { Fr } from "@aztec/aztec.js/fields";
export class IdentityRegistryService extends ServiceContractBase {
    constructor(wallet, deployer, identityRegistryAddress) {
        super(DEFAULT_CONTRACTS.identityRegistry, wallet, identityRegistryAddress, deployer);
    }
    async getIdentityRegistryContract() {
        return (await this.getContract());
    }
    async deployIdentityRegistry() {
        const deployed = await this.deployContract([this.getDeployer()]);
        return deployed;
    }
    async addZkID(account, contractProofData, zk_id, options) {
        this.emitInit();
        const identityRegistry = await this.getIdentityRegistryContract();
        console.log("Adding user to identity registry...");
        console.log("contractProofData: ", contractProofData);
        const newContractProofData = {
            vkey: contractProofData.vkey,
            vkey_hash: contractProofData.vkey_hash,
            proof: contractProofData.proof,
            public_inputs: contractProofData.public_inputs,
        };
        const sendOptions = await this.getSendOptions(account.getAddress(), options);
        const initFn = async () => {
            const interaction = identityRegistry.methods.verify_zkID(newContractProofData, zk_id, true, false);
            return { interaction };
        };
        const buildResult = ({ txHash }) => {
            console.log("success adding");
            return { txHash: txHash };
        };
        return this.sendAndWait(initFn, buildResult, {
            sendOptions,
            profile: options?.profile,
        });
    }
    async removeZkIDWithProof(account, contractProofData, zk_id, options) {
        this.emitInit();
        const identityRegistry = await this.getIdentityRegistryContract();
        console.log("Removing user from identity registry...");
        const sendOptions = await this.getSendOptions(account.getAddress(), options);
        const newContractProofData = {
            vkey: contractProofData.vkey,
            vkey_hash: contractProofData.vkey_hash,
            proof: contractProofData.proof,
            public_inputs: contractProofData.public_inputs,
        };
        const initFn = async () => {
            const interaction = identityRegistry.methods.verify_zkID(newContractProofData, zk_id, false, true);
            return { interaction };
        };
        const buildResult = ({ txHash }) => ({ txHash: txHash });
        return this.sendAndWait(initFn, buildResult, {
            sendOptions,
            profile: options?.profile,
        });
    }
    async removeZkIDWithAddress(account, options) {
        this.emitInit();
        const identityRegistry = await this.getIdentityRegistryContract();
        console.log("Removing user from identity registry...");
        const sendOptions = await this.getSendOptions(account.getAddress(), options);
        const initFn = async () => {
            const interaction = identityRegistry.methods.remove_zkID_with_address();
            return { interaction };
        };
        const buildResult = ({ txHash }) => ({ txHash: txHash });
        return this.sendAndWait(initFn, buildResult, {
            sendOptions,
            profile: options?.profile,
        });
    }
    async getIsValidZkID(zk_id, account) {
        const identityRegistry = await this.getIdentityRegistryContract();
        const zkIdField = Fr.fromString(zk_id.toString());
        try {
            const call = await identityRegistry.methods.is_valid_zkID(zkIdField).getFunctionCall();
            return await this.wallet.simulatePublicCall(call, "bool");
        }
        catch (e) {
            console.log("simulatePublicCall failed, falling back to contract instance method: ", e);
            const simResult = await identityRegistry.methods
                .is_valid_zkID(zkIdField)
                .simulate({ from: account.getAddress() });
            return simResult.result !== 0n;
        }
    }
    async getZkIDFromAddress(address, account) {
        const identityRegistry = await this.getIdentityRegistryContract();
        try {
            const call = await identityRegistry.methods.get_zkID_from_address(address).getFunctionCall();
            return await this.wallet.simulatePublicCall(call, "bigint");
        }
        catch (e) {
            console.log("simulatePublicCall failed, falling back to contract instance method: ", e);
            const response = await identityRegistry.methods
                .get_zkID_from_address(address)
                .simulate({ from: account.getAddress() });
            return BigInt(response.toString());
        }
    }
    async getAddressFromZkID(zk_id, account) {
        const identityRegistry = await this.getIdentityRegistryContract();
        const zkIdField = Fr.fromString(zk_id.toString());
        try {
            const call = await identityRegistry.methods.get_address_from_zkID(zkIdField).getFunctionCall();
            return await this.wallet.simulatePublicCall(call, "address");
        }
        catch (e) {
            console.log("simulatePublicCall failed, falling back to contract instance method: ", e);
            const response = await identityRegistry.methods
                .get_address_from_zkID(zkIdField)
                .simulate({ from: account.getAddress() });
            return AztecAddress.fromBigInt(BigInt(response.toString()));
        }
    }
    async getIsValidAddress(address, account) {
        const identityRegistry = await this.getIdentityRegistryContract();
        try {
            const call = await identityRegistry.methods.is_valid_address(address).getFunctionCall();
            return await this.wallet.simulatePublicCall(call, "bool");
        }
        catch (e) {
            console.log("simulatePublicCall failed, falling back to contract instance method: ", e);
            const simResult = await identityRegistry.methods
                .is_valid_address(address)
                .simulate({ from: account.getAddress() });
            return simResult.result !== 0n;
        }
    }
}
//# sourceMappingURL=IdentityRegistryService.js.map