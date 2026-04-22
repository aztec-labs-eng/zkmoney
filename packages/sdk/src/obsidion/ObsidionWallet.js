import { BaseWallet } from "@aztec/wallet-sdk/base-wallet";
import { ContractService, DEFAULT_CONTRACTS, FPCPaymentType, getFPCContractName, } from "@obsidion/contracts";
import { getPXEConfig } from "@aztec/pxe/config";
import { createPXE as createPXELazy } from "@aztec/pxe/client/lazy";
import { ObsidionAccount } from "./alpha/account/ObsidionAccount.js";
import { ObsidionAccountContractManager, } from "./alpha/account/ObsidionAccountContractManager.js";
import { mergeExecutionPayloads } from "@aztec/stdlib/tx";
import { Fr } from "@aztec/aztec.js/fields";
import { ContractInitializationStatus, TxSimulationResultWithAppOffset } from "@aztec/aztec.js/wallet";
import { NO_FROM } from "@aztec/aztec.js/account";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { createTxFromPublicCalls, FEE_MULTIPLIER } from "../utils/index.js";
import { AccountFeePaymentMethodOptions } from "@aztec/entrypoints/account";
import { GasSettings } from "@aztec/stdlib/gas";
import { ObsidionFeeJuicePaymentMethod, PrivateFeePaymentMethod, PublicFeePaymentMethod, } from "../feePaymentMethod/index.js";
import { Visibility } from "../utils/enums.js";
/**
 * ObsidionWallet for the alpha (non-modular) account system.
 * No authenticator/recovery service registries -- auth is handled by AlphaAuthProvider.
 */
export class ObsidionWallet extends BaseWallet {
    pxe;
    node;
    accounts = new Map();
    feeService = null;
    constructor(pxe, node) {
        super(pxe, node);
        this.pxe = pxe;
        this.node = node;
    }
    /**
     * Set the fee service that decides which fee payment method to use.
     * When set, getDefaultSendOptions delegates to the FeeService
     * (SponsorZk default, Quote fallback) before falling through to
     * the default SPONSOR_FPC path.
     */
    setFeeService(service) {
        this.feeService = service;
    }
    static async create(node, overridePXEConfig, options = { loggers: {} }) {
        const pxeConfig = Object.assign(getPXEConfig(), {
            proverEnabled: overridePXEConfig?.proverEnabled ?? false,
            ...overridePXEConfig,
        });
        const l1Contracts = await node.getL1ContractAddresses();
        const rollupAddress = l1Contracts.rollupAddress;
        pxeConfig.dataDirectory = `pxe-${rollupAddress}`;
        const pxe = await createPXELazy(node, pxeConfig, options);
        return new ObsidionWallet(pxe, node);
    }
    static async createWithPXE(pxe, node) {
        return new ObsidionWallet(pxe, node);
    }
    addAccount(address, account) {
        this.accounts.set(address.toString(), account);
    }
    async getAccountArtifact() {
        return ContractService.getInstance().getArtifactForContract(this.getAccountContractName());
    }
    getAccountContractName() {
        return DEFAULT_CONTRACTS.obsidionAccountAlpha;
    }
    async getContractManagerOptions() {
        return {
            artifact: await this.getAccountArtifact(),
            contractName: this.getAccountContractName(),
        };
    }
    createInitializationChecker() {
        return async (address) => {
            const metadata = await this.getContractMetadata(address);
            return metadata.initializationStatus === ContractInitializationStatus.INITIALIZED;
        };
    }
    async createObsidionAccount(secretKey, authProvider, options) {
        const { updateStatus } = options ?? {};
        updateStatus?.(`Crafting account...`);
        const accountContractManager = await ObsidionAccountContractManager.create(secretKey, await this.getContractManagerOptions(), true);
        const obsidionAccount = new ObsidionAccount(await accountContractManager.getCompleteAddress(), accountContractManager, authProvider, await this.node.getNodeInfo(), this.createInitializationChecker());
        this.addAccount(accountContractManager.address, obsidionAccount);
        return obsidionAccount;
    }
    getObsidionAccountPromise = null;
    async getObsidionAccountWallet(secretKey, authProvider, options) {
        if (this.getObsidionAccountPromise) {
            return await this.getObsidionAccountPromise;
        }
        this.getObsidionAccountPromise = (async () => {
            try {
                let accountContractManager;
                let compAddress;
                const cmOptions = await this.getContractManagerOptions();
                if (options.completeAddress) {
                    accountContractManager = await ObsidionAccountContractManager.createFromCompleteAddress(secretKey, options.completeAddress, cmOptions, options.register ?? false);
                    compAddress = options.completeAddress;
                }
                else {
                    accountContractManager = await ObsidionAccountContractManager.create(secretKey, cmOptions, options.register ?? false);
                    compAddress = await accountContractManager.getCompleteAddress();
                }
                const obsidionAccount = new ObsidionAccount(compAddress, accountContractManager, authProvider, await this.node.getNodeInfo(), this.createInitializationChecker());
                this.addAccount(accountContractManager.address, obsidionAccount);
                await new Promise((resolve) => setTimeout(resolve, 500));
                return obsidionAccount;
            }
            catch (error) {
                this.getObsidionAccountPromise = null;
                throw error;
            }
        })();
        return await this.getObsidionAccountPromise;
    }
    async getDefaultSendOptions(from, options) {
        const contractService = ContractService.getInstance();
        const gas = options?.gasSettings || (await this.getGasSettings());
        const paymentType = options?.fpcPaymentType ?? FPCPaymentType.SPONSOR_FPC;
        // Commented out for now as we wait for app attest working
        // 1. Try FeeService (SponsorZk → Quote fallback)
        if (this.feeService && paymentType === FPCPaymentType.SPONSOR_FPC) {
            const fpcAddress = await contractService.getContractAddress(getFPCContractName(FPCPaymentType.OBSIDION_FPC));
            if (fpcAddress) {
                try {
                    const paymentMethod = await this.feeService.getFeePaymentMethod(from, fpcAddress, this, gas);
                    return { from, fee: { paymentMethod } };
                }
                catch (err) {
                    console.warn("[Wallet] FeeService failed, falling back to default:", err);
                }
            }
        }
        // 2. Default path: SPONSOR_FPC or token FPC (USDC/EURC)
        const contractName = getFPCContractName(paymentType);
        const fpcAddress = await contractService.getContractAddress(contractName);
        console.log(`[Wallet] FPC address for ${contractName}: ${fpcAddress?.toString().slice(0, 10)}...`);
        if (!fpcAddress) {
            throw new Error(`FPC address not found for payment type: ${paymentType}`);
        }
        let paymentMethod;
        console.log(`[Wallet] Using default path: paymentType=${paymentType}`);
        if (paymentType === FPCPaymentType.SPONSOR_FPC) {
            paymentMethod = new ObsidionFeeJuicePaymentMethod(fpcAddress, gas);
        }
        else {
            const visibility = options?.visibility ?? Visibility.PUBLIC;
            if (visibility === Visibility.PRIVATE) {
                paymentMethod = new PrivateFeePaymentMethod(fpcAddress, from, this, gas);
            }
            else {
                paymentMethod = new PublicFeePaymentMethod(fpcAddress, from, this, gas);
            }
        }
        return {
            from,
            fee: { paymentMethod },
        };
    }
    // TODO: use this with the simulation results
    async getGasSettings() {
        const minFees = await this.node.getCurrentMinFees();
        const maxFeesPerGas = minFees.mul(FEE_MULTIPLIER);
        const settings = GasSettings.fallback({ maxFeesPerGas });
        return settings;
    }
    async getAccountFromAddress(address) {
        const account = this.accounts.get(address?.toString() ?? "");
        if (!account) {
            throw new Error(`Account not found in wallet for address: ${address}`);
        }
        return account;
    }
    async getAccounts() {
        return Array.from(this.accounts.values()).map((account) => ({
            alias: account.getAddress().toString(),
            item: account.getAddress(),
        }));
    }
    async simulatePublicCalls(calls) {
        if (calls.length === 0) {
            return [];
        }
        const nodeInfo = await this._getCachedNodeInfo();
        const tx = await createTxFromPublicCalls(nodeInfo, calls);
        const result = await this.node.simulatePublicCalls(tx, true);
        const returnValues = result.publicReturnValues.map((x) => x.values ?? []);
        return returnValues;
    }
    async simulatePublicCall(call, returnType) {
        const result = await this.simulatePublicCalls([call]);
        const value = result[0]?.[0];
        switch (returnType) {
            case "bool":
                return value?.toBigInt() !== 0n;
            case "address":
                if (!value)
                    throw new Error("Failed to get address from public call");
                return AztecAddress.fromField(value);
            case "bigint":
                return value?.toBigInt() ?? 0n;
            case "fr":
            default:
                return value;
        }
    }
    async simulateTx(executionPayload, opts) {
        if (opts.from === NO_FROM) {
            throw new Error("ObsidionWallet.simulateTx does not support NO_FROM — use a concrete AztecAddress");
        }
        const feeOptions = await this.completeFeeOptions({
            from: opts.from,
            feePayer: executionPayload.feePayer,
            gasSettings: opts.fee?.gasSettings,
            forEstimation: !!opts.fee?.estimateGas,
        });
        const feeExecutionPayload = await feeOptions.walletFeePaymentMethod?.getExecutionPayload();
        const executionOptions = {
            txNonce: Fr.random(),
            cancellable: this.cancellableTransactions,
            feePaymentMethodOptions: feeOptions.accountFeePaymentMethodOptions ?? AccountFeePaymentMethodOptions.EXTERNAL,
        };
        const finalPayload = feeExecutionPayload
            ? mergeExecutionPayloads([feeExecutionPayload, executionPayload])
            : executionPayload;
        const realAccount = await this.getAccountFromAddress(opts.from);
        const txRequest = await realAccount.createTxExecutionRequest(finalPayload, feeOptions.gasSettings, await this.getChainInfo(), executionOptions);
        const result = await this.pxe.simulateTx(txRequest, {
            simulatePublic: true,
            skipTxValidation: true,
            skipFeeEnforcement: true,
            scopes: this.scopesFrom(opts.from),
        });
        const appCallOffset = (feeExecutionPayload?.calls.length ?? 0) + 1;
        return TxSimulationResultWithAppOffset.fromResultAndOffset(result, appCallOffset);
    }
    static NODE_INFO_CACHE_TTL_MS = 30_000;
    _nodeInfoPromise = null;
    _nodeInfoCacheExpiry = 0;
    async _getCachedNodeInfo() {
        const now = Date.now();
        if (this._nodeInfoPromise && now < this._nodeInfoCacheExpiry) {
            return this._nodeInfoPromise;
        }
        this._nodeInfoPromise = (async () => {
            const info = await this.node.getNodeInfo();
            const blockHeader = (await this.node.getBlockHeader());
            return { info, blockHeader };
        })();
        this._nodeInfoCacheExpiry = now + ObsidionWallet.NODE_INFO_CACHE_TTL_MS;
        return this._nodeInfoPromise;
    }
}
//# sourceMappingURL=ObsidionWallet.js.map