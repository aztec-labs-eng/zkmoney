import { ServiceBase } from "../../ServiceBase.js";
import assert from "assert";
/**
 * Claim service for direct paylinks — no proof needed.
 * Calls contract.methods.claim!() with zero arguments.
 */
export class PaylinkDirectClaimService extends ServiceBase {
    sender;
    contractAddress;
    constructor(wallet, sender) {
        super(wallet);
        this.sender = sender;
    }
    async claimPayment(contractInstance, _proof, recipient, options) {
        this.emitInit();
        assert(contractInstance, "Contract instance required");
        const sendOptions = await this.getSendOptions(this.sender.getAddress(), options);
        const initFn = async () => {
            const interaction = contractInstance.methods.claim();
            return { interaction };
        };
        const buildResult = ({ txHash, receipt }) => ({
            txHash: txHash,
            receipt: receipt,
        });
        return this.sendAndWait(initFn, buildResult, {
            sendOptions: {
                ...sendOptions,
                from: recipient.getAddress(),
                additionalScopes: [contractInstance.address],
            },
            profile: options?.profile,
        });
    }
}
//# sourceMappingURL=PaylinkDirectClaimService.js.map