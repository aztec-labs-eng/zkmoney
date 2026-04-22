import { ServiceBase } from "../../ServiceBase.js";
import assert from "assert";
export class PaylinkTwitterClaimService extends ServiceBase {
    sender;
    contractAddress; // Stored after claim registration
    constructor(wallet, sender) {
        super(wallet);
        this.sender = sender;
    }
    /**
     * Claim a payment using Twitter zkTLS attestation
     */
    async claimPayment(contractInstance, attestation, recipient, options) {
        this.emitInit();
        assert(contractInstance, "Contract instance does not have a claim method");
        const sendOptions = await this.getSendOptions(this.sender.getAddress(), options);
        const initFn = async () => {
            const interaction = contractInstance.methods.claim(attestation.publicKeyX, attestation.publicKeyY, attestation.hash, attestation.signature, attestation.requestUrls[0], attestation.allowedUrls[0], attestation.dataHashes[0], attestation.plainJsonResponses[0], attestation.id);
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
//# sourceMappingURL=PaylinkTwitterClaimService.js.map