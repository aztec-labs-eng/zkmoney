import { Tx } from "@aztec/stdlib/tx";
import { waitForTx } from "@aztec/aztec.js/node";
import { NO_WAIT } from "@aztec/aztec.js/contracts";
import { SimulationError } from "@aztec/stdlib/errors";
import { inspect } from "util";
/**
 * A proven transaction that can be sent to the network. Returned by the `prove` method of the test wallet
 */
export class ProvenTx extends Tx {
    node;
    offchainEffects;
    stats;
    constructor(node, tx, offchainEffects, stats) {
        super(tx.getTxHash(), tx.data, tx.chonkProof, tx.contractClassLogFields, tx.publicFunctionCalldata);
        this.node = node;
        this.offchainEffects = offchainEffects;
        this.stats = stats;
    }
    async send(options) {
        const txHash = this.getTxHash();
        await this.node.sendTx(this).catch((err) => {
            throw this.contextualizeError(err, inspect(this));
        });
        if (options?.wait === NO_WAIT) {
            return txHash;
        }
        const waitOpts = typeof options?.wait === "object" ? options.wait : undefined;
        return await waitForTx(this.node, txHash, waitOpts);
    }
    contextualizeError(err, ...context) {
        let contextStr = "";
        if (context.length > 0) {
            contextStr = `\nContext:\n${context.join("\n")}`;
        }
        if (err instanceof SimulationError) {
            err.setAztecContext(contextStr);
        }
        return err;
    }
}
//# sourceMappingURL=ProvenTx.js.map