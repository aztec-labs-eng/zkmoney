import { ServiceBase } from "../../ServiceBase.js";
import assert from "assert";
export class PaylinkZKPNameClaimService extends ServiceBase {
    sender;
    contractAddress; // Stored after claim registration
    constructor(wallet, sender) {
        super(wallet);
        this.sender = sender;
    }
    /**
     * Claim a payment using zkPassport name proof
     */
    async claimPayment(contractInstance, proof, recipient, options) {
        this.emitInit();
        assert(contractInstance, "Contract instance does not have a claim method");
        const sendOptions = await this.getSendOptions(this.sender.getAddress(), options);
        const initFn = async () => {
            const interaction = contractInstance.methods.claim(proof);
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
//# sourceMappingURL=PaylinkZKPNameClaimService.js.map