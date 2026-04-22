import { Fr } from "@aztec/foundation/curves/bn254";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { AppAttestFeePaymentMethod } from "./app_attest_fee_payment_method.js";
import { QuoteFPCFeePaymentMethod } from "./quote_fee_payment_method.js";
import { ZKAppAttestFeePaymentMethod } from "./zk_app_attest_fee_payment_method.js";
/**
 * Build the correct FeePaymentMethod from a unified fee response.
 * The caller never needs to branch on flow type.
 */
export function createPaymentMethodFromResponse(params) {
    const { response, fpcAddress, gasSettings, sender, wallet } = params;
    if (response.flow === "sponsor") {
        const signatureBytes = Array.from(Buffer.from(response.signature, "base64"));
        const maxFee = BigInt(response.maxFee);
        const userIdHash = Fr.fromHexString(response.userIdHash);
        return new AppAttestFeePaymentMethod(fpcAddress, gasSettings, signatureBytes, response.date, response.txIndex, userIdHash, maxFee);
    }
    if (response.flow === "sponsor_zk") {
        const certChainVkey = response.certChainVkey.map((hex) => Fr.fromHexString(hex));
        const certChainProof = response.certChainProof.map((hex) => Fr.fromHexString(hex));
        const grumpkinPkX = Fr.fromHexString(response.grumpkinPkX);
        const grumpkinPkY = Fr.fromHexString(response.grumpkinPkY);
        const signatureBytes = Array.from(Buffer.from(response.signature, "base64"));
        const maxFee = BigInt(response.maxFee);
        const userIdHash = Fr.fromHexString(response.userIdHash);
        return new ZKAppAttestFeePaymentMethod(fpcAddress, gasSettings, certChainVkey, certChainProof, grumpkinPkX, grumpkinPkY, signatureBytes, response.date, response.txIndex, userIdHash, maxFee);
    }
    // Quote flow
    const sigBytes = Buffer.from(response.signature, "hex");
    const quoteSig = Array.from(sigBytes);
    const operatorAddress = AztecAddress.fromString(response.operatorAddress);
    const acceptedAsset = AztecAddress.fromString(response.acceptedAsset);
    const aaPaymentAmount = BigInt(response.aaPaymentAmount);
    const validUntil = BigInt(response.validUntil);
    return new QuoteFPCFeePaymentMethod(fpcAddress, operatorAddress, acceptedAsset, sender, wallet, gasSettings, aaPaymentAmount, validUntil, quoteSig);
}
//# sourceMappingURL=unified_fee_helper.js.map