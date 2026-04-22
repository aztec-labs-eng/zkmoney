import { ServiceBase } from "../../ServiceBase.js";
import { Fr } from "@aztec/aztec.js/fields";
import assert from "assert";
export class PaylinkEmailClaimService extends ServiceBase {
    sender;
    constructor(wallet, sender) {
        super(wallet);
        this.sender = sender;
    }
    async claimPayment(contractInstance, proof, recipient, options) {
        this.emitInit();
        assert(proof.zkProof, "zkProof is required");
        const { vkey, proof: proofFields, public_inputs } = proof.zkProof;
        const [caller, emailHash, preEmailHash, audHash, iat, jwkId] = public_inputs.map((hex) => Fr.fromHexString(hex));
        const sendOptions = await this.getSendOptions(this.sender.getAddress(), options);
        const initFn = async () => {
            const interaction = contractInstance.methods.claim(vkey, proofFields, caller, emailHash, preEmailHash, audHash, iat, jwkId);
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
//# sourceMappingURL=PaylinkEmailClaimService.js.map