import { FunctionCall } from "@aztec/stdlib/abi";
import { NodeInfo } from "@aztec/aztec.js/node";
import { BlockHeader, Tx } from "@aztec/stdlib/tx";
export declare function createTxFromPublicCalls({ info, blockHeader }: {
    info: NodeInfo;
    blockHeader: BlockHeader;
}, calls: FunctionCall[]): Promise<Tx>;
//# sourceMappingURL=simulatePublic.d.ts.map