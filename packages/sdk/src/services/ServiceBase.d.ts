import { EventEmitter } from "eventemitter3";
import { ContractService, ContractName } from "@obsidion/contracts";
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { ContractBase, ContractFunctionInteraction, DeployMethod, DeployOptions, SendInteractionOptions, SimulateInteractionOptions } from "@aztec/aztec.js/contracts";
import { Account } from "@aztec/aztec.js/account";
import { ExecutionPayload, TxExecutionRequest, TxReceipt } from "@aztec/stdlib/tx";
import { FieldsOf } from "@aztec/foundation/types";
/**
 * Base options for all service methods that interact with contracts
 */
export interface BaseServiceMethodOptions {
    /** Options for the send transaction */
    sendOptions?: SendInteractionOptions;
    /** If true, profile the transaction before sending (logs gate counts) */
    profile?: boolean;
}
/**
 * Generic method options type that combines base options with method-specific options
 */
export type MethodOptions<T extends object = object> = BaseServiceMethodOptions & T;
/**
 * Options for sendAndWaitPayload profiling
 */
export interface SendAndWaitPayloadOptions {
    /** If true, profile the transaction before sending */
    profile?: boolean;
    /** The ExecutionPayload to profile (required if profile is true) */
    payloadForProfile?: ExecutionPayload;
    /** The 'from' address for profiling */
    profileFrom?: AztecAddress;
    /** Optional label for the profile output */
    profileLabel?: string;
}
/**
 * Options for sendAndWaitTxRequest
 */
export interface SendAndWaitTxRequestOptions {
    /** If true, profile the transaction before sending */
    profile?: boolean;
    /** Optional label for the profile output */
    profileLabel?: string;
}
export declare class ServiceBase extends EventEmitter {
    protected wallet: ObsidionWallet;
    protected _lastProfileSteps: {
        method: string;
        gateCount: number;
    }[] | undefined;
    /** Delegate whose profile steps are used as fallback when this service has none. */
    protected _profileDelegate: ServiceBase | undefined;
    constructor(wallet: ObsidionWallet);
    get lastProfileSteps(): {
        method: string;
        gateCount: number;
    }[] | undefined;
    emitInit(): void;
    emitProveAndSend(): void;
    emitMining(): void;
    emitSuccess(txHash: string): void;
    emitFailed(txHash: string | undefined): void;
    /**
     * Get send options, using provided options or falling back to wallet defaults.
     * @param from - The sender address for default options
     * @param options - Optional method options that may contain sendOptions
     * @returns SendInteractionOptions to use for the transaction
     */
    protected getSendOptions(from: AztecAddress, options?: BaseServiceMethodOptions): Promise<SendInteractionOptions>;
    /**
     * Internal helper to log profile results as a formatted table.
     * @param executionSteps - The execution steps from the profile result
     * @param label - Label to display in the header (string or array of strings)
     */
    private logProfileResult;
    /**
     * Profile a contract interaction and log gate counts.
     * This profiles the transaction without actually sending it.
     * @param interaction The contract function interaction or deploy method to profile
     * @param options Simulation options including the 'from' address
     */
    protected profileInteraction(interaction: ContractFunctionInteraction | DeployMethod, options: SimulateInteractionOptions): Promise<{
        method: string;
        gateCount: number;
    }[]>;
    /**
     * Helper to send a transaction and wait for completion with standardized emit lifecycle.
     * Supports optional profiling before sending the transaction.
     *
     * @param initFn Function that returns the interaction and any extra data { interaction, ...extra }
     * @param buildResult Function that transforms the result after tx is mined (can be async)
     * @param options Optional options including sendOptions and profile flag
     */
    protected sendAndWait<TInit extends {
        interaction: ContractFunctionInteraction;
    }, TResult>(initFn: () => Promise<TInit>, buildResult: (data: Omit<TInit, "interaction"> & {
        txHash: string;
        receipt: TxReceipt;
    }) => TResult | Promise<TResult>, options?: BaseServiceMethodOptions): {
        txPromise: Promise<TResult>;
        txHash: Promise<string>;
    };
    /**
     * Helper to send an ExecutionPayload and wait for completion with standardized emit lifecycle.
     * Use this when you need to send a merged payload (multiple calls) via an account's entrypoint.
     *
     * Unlike `sendAndWait`, this method expects the caller to provide a function that returns
     * a receipt directly (since the new API waits by default).
     *
     * @param sendFn Function that sends the payload and returns FieldsOf<TxReceipt>
     * @param buildResult Function that transforms the result after tx is mined (can be async)
     * @param options Optional profiling options
     *
     * @example
     * ```typescript
     * const setupPayload = await this.buildSetupPayload(account, token)
     * return this.sendAndWaitPayload(
     *   async () => account.sendPayload(setupPayload, feePaymentMethod),
     *   (receipt) => ({ txHash: receipt.txHash.toString() }),
     *   {
     *     profile: true,
     *     payloadForProfile: setupPayload,
     *     profileFrom: account.getAddress(),
     *     profileLabel: "setup-payload"
     *   }
     * )
     * ```
     */
    protected sendAndWaitPayload<TResult>(sendFn: () => Promise<FieldsOf<TxReceipt>>, buildResult: (receipt: FieldsOf<TxReceipt>) => TResult | Promise<TResult>, options?: SendAndWaitPayloadOptions): {
        txPromise: Promise<TResult>;
        txHash: Promise<string>;
    };
    /**
     * Profile an ExecutionPayload and log gate counts.
     * Use this for transactions built from merged payloads that go through an account's entrypoint.
     *
     * @param payload - The execution payload to profile
     * @param from - The sender address for profiling context
     * @param label - Optional label for the profile output
     */
    protected profilePayload(payload: ExecutionPayload, from: AztecAddress, label?: string): Promise<{
        method: string;
        gateCount: number;
    }[]>;
    /**
     * Profile a TxExecutionRequest and log gate counts.
     * Use this for transactions built manually (e.g., recovery entrypoints)
     * that don't go through ContractFunctionInteraction.
     *
     * @param txRequest - The transaction execution request to profile
     * @param label - Optional label for the profile output
     */
    protected profileTxRequest(txRequest: TxExecutionRequest, label?: string): Promise<{
        method: string;
        gateCount: number;
    }[]>;
    /**
     * Helper to send a TxExecutionRequest and wait for completion with standardized emit lifecycle.
     * Use this for transactions that are built manually (e.g., recovery entrypoints with auth witnesses
     * and capsules) that don't go through ContractFunctionInteraction.
     *
     * @param buildFn Function that builds and returns the TxExecutionRequest and any extra data
     * @param buildResult Function that transforms the result after tx is mined (can be async)
     * @param options Optional profiling options
     *
     * @example
     * ```typescript
     * return this.sendAndWaitTxRequest(
     *   async () => {
     *     const txRequest = await this.buildProposeRecoveryTxRequest(params)
     *     return { txRequest }
     *   },
     *   ({ txHash }) => ({ txHash }),
     *   { profile: true, profileLabel: "propose-recovery" }
     * )
     * ```
     */
    protected sendAndWaitTxRequest<TInit extends {
        txRequest: TxExecutionRequest;
    }, TResult>(buildFn: () => Promise<TInit>, buildResult: (data: Omit<TInit, "txRequest"> & {
        txHash: string;
        receipt: TxReceipt;
    }) => TResult | Promise<TResult>, options?: SendAndWaitTxRequestOptions): {
        txPromise: Promise<TResult>;
        txHash: Promise<string>;
    };
}
export declare abstract class ServiceContractBase extends ServiceBase {
    private static registrationPromises;
    protected contractService: ContractService;
    private deploymentInProgress;
    protected contractAddress: AztecAddress | undefined;
    protected contractName: ContractName;
    protected contract: ContractBase | undefined;
    protected deployer?: Account;
    constructor(contractName: ContractName, wallet: ObsidionWallet, contractAddress?: AztecAddress, deployer?: Account, contractService?: ContractService);
    protected getDeployer(): AztecAddress;
    private registerContract;
    protected ensureContractsRegistered(): Promise<void>;
    getContractAddress(): Promise<AztecAddress>;
    protected getContract(address?: AztecAddress): Promise<ContractBase>;
    protected deployContract(args: any[], options?: DeployOptions): Promise<ContractBase | undefined>;
    private deployContractInternal;
}
//# sourceMappingURL=ServiceBase.d.ts.map