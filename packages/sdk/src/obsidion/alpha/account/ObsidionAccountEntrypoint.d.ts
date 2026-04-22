import { ExecutionPayload, TxExecutionRequest } from "@aztec/stdlib/tx";
import { ChainInfo, EntrypointInterface } from "@aztec/entrypoints/interfaces";
import { DefaultAccountEntrypointOptions } from "@aztec/entrypoints/account";
import { GasSettings } from "@aztec/stdlib/gas";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { AlphaAuthProvider } from "../auth/AlphaAuthProvider.js";
export declare const DEFAULT_CHAIN_ID = 31337;
export declare const DEFAULT_VERSION = 1;
export interface AlphaSetupParams {
    pubkeyX: Buffer;
    pubkeyY: Buffer;
}
export interface AlphaEntrypointOptions extends DefaultAccountEntrypointOptions {
    isSetup: boolean;
    setupParams?: AlphaSetupParams;
}
export declare class ObsidionAccountEntrypoint implements EntrypointInterface {
    private address;
    private authProvider;
    private chainId;
    private version;
    constructor(address: AztecAddress, authProvider: AlphaAuthProvider, chainId?: number, version?: number);
    setAuthProvider(authProvider: AlphaAuthProvider): void;
    createTxExecutionRequest(exec: ExecutionPayload, gasSettings: GasSettings, chainInfo: ChainInfo, options: AlphaEntrypointOptions): Promise<TxExecutionRequest>;
    private buildArgs;
    private buildArgsWithIntent;
    wrapExecutionPayload(exec: ExecutionPayload, _chainInfo: ChainInfo, options: DefaultAccountEntrypointOptions): Promise<ExecutionPayload>;
    private buildEntrypointCallData;
    private getEntrypointType;
    private getEntrypointAbi;
    private getEntrypointWithIntentAbi;
}
//# sourceMappingURL=ObsidionAccountEntrypoint.d.ts.map