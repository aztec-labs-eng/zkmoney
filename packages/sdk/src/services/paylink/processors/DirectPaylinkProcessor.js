import { DEFAULT_CONTRACTS } from "@obsidion/contracts";
import { BasePaylinkProcessor } from "./BasePaylinkProcessor.js";
/**
 * Processor for direct paylinks — no identity verification.
 * Anyone who holds the link can claim.
 */
export class DirectPaylinkProcessor extends BasePaylinkProcessor {
    /**
     * Direct paylinks have no commitment — always returns 0n.
     * The contract internally uses hash=0 for the note.
     */
    async computeCommitmentHash(_input) {
        return 0n;
    }
    getContractName() {
        return DEFAULT_CONTRACTS.paylinkDirect;
    }
    /**
     * Direct paylink deposit takes only 3 args: amount, from_claimable, until_claimable.
     * No hash parameter — the contract sets hash=0 internally.
     */
    getConstructorArgs(args) {
        return [args.amount, args.from_claimable, args.until_claimable];
    }
    /**
     * No claim inputs needed — claim() takes zero arguments.
     */
    async prepareClaimInputs(_proof) {
        return null;
    }
}
//# sourceMappingURL=DirectPaylinkProcessor.js.map