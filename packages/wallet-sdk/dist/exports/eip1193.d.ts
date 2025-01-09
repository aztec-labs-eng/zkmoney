import { AccountWallet, AztecAddress, CompleteAddress, FunctionSelector, TxExecutionRequest, type NodeInfo, type PXE } from "@aztec/aztec.js";
import type { ExecutionRequestInit } from "@aztec/aztec.js/entrypoint";
import type { FunctionCall, PrivateExecutionResult } from "@aztec/circuit-types";
import type { Eip1193Provider } from "../types.js";
export declare class SessionKeyManager {
    #private;
    private readonly address;
    constructor(address: AztecAddress);
    loadSessions(): void;
    saveSessions(): void;
    addSessions(targets: AztecAddress[], selectors: FunctionSelector[]): void;
    removeSessions(key: string): void;
    getSessions(): Map<string, {
        target: AztecAddress;
        selector: string;
    }>;
    getSession(key: string): {
        target: AztecAddress;
        selector: string;
    } | undefined;
    checkIsSessionTx(calls: FunctionCall[]): {
        isSessionTx: boolean;
        sessionId: string;
    };
    getSessionId(targetContract: string, selector: string): string;
}
export declare class Eip1193Account extends AccountWallet {
    #private;
    constructor(completeAddress: CompleteAddress, eip1193Provider: Eip1193Provider, pxe: PXE, nodeInfo: NodeInfo);
    sendTx(tx: any): Promise<import("@aztec/foundation/buffer").Buffer32>;
    proveTx(txRequest: TxExecutionRequest, privateExecutionResult: PrivateExecutionResult): Promise<any>;
    simulateTx(txRequest: TxExecutionRequest, simulatePublic: boolean, msgSender: AztecAddress, skipTxValidation: boolean): Promise<any>;
    createTxExecutionRequest(executions: ExecutionRequestInit): Promise<any>;
    addSessionKeys(targets: AztecAddress[], selectors: FunctionSelector[], functionNames: string[]): Promise<void>;
    getSessionKeyManager(): SessionKeyManager;
}
//# sourceMappingURL=eip1193.d.ts.map