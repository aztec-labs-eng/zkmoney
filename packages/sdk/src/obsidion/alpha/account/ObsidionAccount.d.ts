import { Account } from "@aztec/aztec.js/account";
import { ChainInfo } from "@aztec/entrypoints/interfaces";
import { GasSettings } from "@aztec/stdlib/gas";
import { AlphaEntrypointOptions } from "./ObsidionAccountEntrypoint.js";
import { Fq, Fr } from "@aztec/aztec.js/fields";
import { AuthWitness } from "@aztec/stdlib/auth-witness";
import { CompleteAddress, NodeInfo, type ContractInstanceWithAddress } from "@aztec/stdlib/contract";
import { TxExecutionRequest } from "@aztec/stdlib/tx";
import { AlphaAuthProvider } from "../auth/AlphaAuthProvider.js";
import { ObsidionAccountContractManager } from "./ObsidionAccountContractManager.js";
import { CallIntent, IntentInnerHash } from "@aztec/aztec.js/authorization";
import { ExecutionPayload } from "@aztec/stdlib/tx";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
export type InitializationChecker = (address: AztecAddress) => Promise<boolean>;
/**
 * Alpha account implementation.
 * Non-modular: no module dispatch, no recovery, no delegation.
 * Signature verification is inline in the contract.
 */
export declare class ObsidionAccount implements Account {
    private completeAddress;
    private manager;
    private checkInitialized?;
    private entrypoint;
    private currentAuthProvider;
    private chainId;
    private version;
    private isInitializedCache;
    constructor(completeAddress: CompleteAddress, manager: ObsidionAccountContractManager, authProvider: AlphaAuthProvider, nodeInfo: Pick<NodeInfo, "l1ChainId" | "rollupVersion">, checkInitialized?: InitializationChecker | undefined);
    getChainId(): Fr;
    getVersion(): Fr;
    getEncryptionSecret(): Promise<Fq>;
    getCompleteAddress(): CompleteAddress;
    getAddress(): AztecAddress;
    wrapExecutionPayload(exec: ExecutionPayload, chainInfo: ChainInfo, options?: any): Promise<ExecutionPayload>;
    getIsInitialized(): Promise<boolean>;
    createTxExecutionRequest(exec: ExecutionPayload, gasSettings: GasSettings, chainInfo: ChainInfo, options: AlphaEntrypointOptions): Promise<TxExecutionRequest>;
    createAuthWit(messageHashOrIntent: Fr | Buffer | CallIntent | IntentInnerHash): Promise<AuthWitness>;
    private getMessageHash;
    getAuthProvider(): AlphaAuthProvider;
    getContractInstance(): Promise<ContractInstanceWithAddress>;
    setAuthProvider(authProvider: AlphaAuthProvider): void;
}
//# sourceMappingURL=ObsidionAccount.d.ts.map