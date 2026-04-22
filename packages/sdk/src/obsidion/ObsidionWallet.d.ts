import { BaseWallet } from "@aztec/wallet-sdk/base-wallet";
import { FPCPaymentType, ContractName } from "@obsidion/contracts";
import { type PXEConfig } from "@aztec/pxe/config";
import { PXE, PXECreationOptions } from "@aztec/pxe/client/lazy";
import { ObsidionAccount } from "./alpha/account/ObsidionAccount.js";
import { AlphaContractManagerOptions } from "./alpha/account/ObsidionAccountContractManager.js";
import { AlphaAuthProvider } from "./alpha/auth/AlphaAuthProvider.js";
import { ExecutionPayload } from "@aztec/stdlib/tx";
import { AztecNode } from "@aztec/aztec.js/node";
import { Fr } from "@aztec/aztec.js/fields";
import { Aliased, TxSimulationResultWithAppOffset } from "@aztec/aztec.js/wallet";
import { Account } from "@aztec/aztec.js/account";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { SendInteractionOptions, SimulateInteractionOptions } from "@aztec/aztec.js/contracts";
import { CompleteAddress } from "@aztec/aztec.js/addresses";
import { ContractArtifact, FunctionCall } from "@aztec/stdlib/abi";
import { GasSettings } from "@aztec/stdlib/gas";
import { Visibility } from "../utils/enums.js";
import { ClientFeeService } from "../services/ClientFeeService.js";
export type CreateObsidionAccountWalletOptions = {
    timeout?: number;
    updateStatus?: (status: string) => void;
};
export type GetObsidionAccountWalletOptions = {
    completeAddress?: CompleteAddress;
    register?: boolean;
};
export interface FeePaymentOptions {
    visibility?: Visibility;
    fpcPaymentType?: FPCPaymentType;
    gasSettings?: GasSettings;
}
/**
 * ObsidionWallet for the alpha (non-modular) account system.
 * No authenticator/recovery service registries -- auth is handled by AlphaAuthProvider.
 */
export declare class ObsidionWallet extends BaseWallet {
    pxe: PXE;
    node: AztecNode;
    accounts: Map<string, Account>;
    feeService: ClientFeeService | null;
    constructor(pxe: PXE, node: AztecNode);
    /**
     * Set the fee service that decides which fee payment method to use.
     * When set, getDefaultSendOptions delegates to the FeeService
     * (SponsorZk default, Quote fallback) before falling through to
     * the default SPONSOR_FPC path.
     */
    setFeeService(service: ClientFeeService | null): void;
    static create(node: AztecNode, overridePXEConfig?: Partial<PXEConfig>, options?: PXECreationOptions): Promise<ObsidionWallet>;
    static createWithPXE(pxe: PXE, node: AztecNode): Promise<ObsidionWallet>;
    protected addAccount(address: AztecAddress, account: Account): void;
    protected getAccountArtifact(): Promise<ContractArtifact>;
    protected getAccountContractName(): ContractName;
    protected getContractManagerOptions(): Promise<AlphaContractManagerOptions>;
    protected createInitializationChecker(): (address: AztecAddress) => Promise<boolean>;
    createObsidionAccount(secretKey: Fr, authProvider: AlphaAuthProvider, options?: CreateObsidionAccountWalletOptions): Promise<ObsidionAccount>;
    private getObsidionAccountPromise;
    getObsidionAccountWallet(secretKey: Fr, authProvider: AlphaAuthProvider, options: GetObsidionAccountWalletOptions): Promise<ObsidionAccount>;
    getDefaultSendOptions(from: AztecAddress, options?: FeePaymentOptions): Promise<SendInteractionOptions>;
    protected getGasSettings(): Promise<GasSettings>;
    getAccountFromAddress(address: AztecAddress): Promise<Account>;
    getAccounts(): Promise<Aliased<AztecAddress>[]>;
    simulatePublicCalls(calls: FunctionCall[]): Promise<Fr[][]>;
    simulatePublicCall(call: FunctionCall): Promise<Fr | undefined>;
    simulatePublicCall(call: FunctionCall, returnType: "fr"): Promise<Fr | undefined>;
    simulatePublicCall(call: FunctionCall, returnType: "bool"): Promise<boolean>;
    simulatePublicCall(call: FunctionCall, returnType: "address"): Promise<AztecAddress>;
    simulatePublicCall(call: FunctionCall, returnType: "bigint"): Promise<bigint>;
    simulateTx(executionPayload: ExecutionPayload, opts: SimulateInteractionOptions): Promise<TxSimulationResultWithAppOffset>;
    private static readonly NODE_INFO_CACHE_TTL_MS;
    private _nodeInfoPromise;
    private _nodeInfoCacheExpiry;
    private _getCachedNodeInfo;
}
//# sourceMappingURL=ObsidionWallet.d.ts.map