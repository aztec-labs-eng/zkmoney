import { OffchainEffect, ProvingStats, Tx, TxHash, TxReceipt } from "@aztec/stdlib/tx";
import { AztecNode } from "@aztec/aztec.js/node";
import { NoWait, WaitOpts } from "@aztec/aztec.js/contracts";
export type ProvenTxSendOpts = {
    wait?: NoWait | WaitOpts;
};
export type ProvenTxSendReturn<T extends NoWait | WaitOpts | undefined> = T extends NoWait ? TxHash : TxReceipt;
/**
 * A proven transaction that can be sent to the network. Returned by the `prove` method of the test wallet
 */
export declare class ProvenTx extends Tx {
    private node;
    offchainEffects: OffchainEffect[];
    stats?: ProvingStats | undefined;
    constructor(node: AztecNode, tx: Tx, offchainEffects: OffchainEffect[], stats?: ProvingStats | undefined);
    send(options?: Omit<ProvenTxSendOpts, "wait">): Promise<TxReceipt>;
    send<W extends ProvenTxSendOpts["wait"]>(options: ProvenTxSendOpts & {
        wait: W;
    }): Promise<ProvenTxSendReturn<W>>;
    private contextualizeError;
}
//# sourceMappingURL=ProvenTx.d.ts.map