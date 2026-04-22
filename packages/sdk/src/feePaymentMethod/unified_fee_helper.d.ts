import { FeePaymentMethod } from "@aztec/aztec.js/fee";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { GasSettings } from "@aztec/stdlib/gas";
import { BaseWallet } from "@aztec/wallet-sdk/base-wallet";
interface SponsorFlowResponse {
    flow: "sponsor";
    signature: string;
    date: number;
    txIndex: number;
    userIdHash: string;
    maxFee: string;
}
interface SponsorZKFlowResponse {
    flow: "sponsor_zk";
    /** Cert chain verification key as hex-encoded Field array. */
    certChainVkey: string[];
    /** Cert chain proof as hex-encoded Field array. */
    certChainProof: string[];
    /** Grumpkin public key X coordinate (hex-encoded Field). */
    grumpkinPkX: string;
    /** Grumpkin public key Y coordinate (hex-encoded Field). */
    grumpkinPkY: string;
    /** 64-byte Schnorr signature (base64). */
    signature: string;
    date: number;
    txIndex: number;
    userIdHash: string;
    maxFee: string;
}
interface QuoteFlowResponse {
    flow: "quote";
    acceptedAsset: string;
    fjAmount: string;
    aaPaymentAmount: string;
    validUntil: number;
    signature: string;
    operatorAddress: string;
}
type UnifiedFeeResponse = SponsorFlowResponse | SponsorZKFlowResponse | QuoteFlowResponse;
export interface CreatePaymentMethodParams {
    response: UnifiedFeeResponse;
    fpcAddress: AztecAddress;
    gasSettings: GasSettings;
    /** Needed for quote flow (msg_sender). */
    sender: AztecAddress;
    /** Needed for quote flow (auth witnesses). */
    wallet: BaseWallet;
}
/**
 * Build the correct FeePaymentMethod from a unified fee response.
 * The caller never needs to branch on flow type.
 */
export declare function createPaymentMethodFromResponse(params: CreatePaymentMethodParams): FeePaymentMethod;
export {};
//# sourceMappingURL=unified_fee_helper.d.ts.map