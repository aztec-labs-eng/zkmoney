import { ContractFunctionInteraction, SimulateInteractionOptions, DeployMethod } from "@aztec/aztec.js/contracts";
import { TxHash } from "@aztec/stdlib/tx";
export declare function profileInteraction(interaction: ContractFunctionInteraction | DeployMethod, options: SimulateInteractionOptions): Promise<void>;
export interface TxInspection {
    txHash: string;
    transactionFee: bigint;
    nullifierCount: number;
    noteHashCount: number;
    l2ToL1MsgCount: number;
    publicDataWriteCount: number;
    privateLogCount: number;
    publicLogCount: number;
    contractClassLogCount: number;
}
export declare function inspectTransaction(txHash: TxHash, node: {
    getTxEffect(txHash: any): Promise<any>;
}): Promise<TxInspection>;
//# sourceMappingURL=utils.d.ts.map