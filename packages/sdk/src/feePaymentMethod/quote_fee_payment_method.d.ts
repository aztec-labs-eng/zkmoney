import { FeePaymentMethod } from "@aztec/aztec.js/fee";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import type { GasSettings } from "@aztec/stdlib/gas";
import { ExecutionPayload } from "@aztec/stdlib/tx";
import { BaseWallet } from "@aztec/wallet-sdk/base-wallet";
/**
 * Fee payment method for the FPCMultiAsset contract.
 *
 * Uses a quote-based model: the operator signs a Schnorr quote binding
 * (asset, amounts, expiry, user). The user pays via private-to-private
 * token transfer to the operator. No refund mechanism — the fee is fixed
 * at quote time.
 */
export declare class QuoteFPCFeePaymentMethod implements FeePaymentMethod {
    /** Address of the deployed FPCMultiAsset contract. */
    private paymentContract;
    /** Address of the operator who receives token payment. */
    private operatorAddress;
    /** Token address the user pays with (e.g. USDC). */
    private acceptedAsset;
    /** The user's Aztec address (msg_sender). */
    private sender;
    /** Wallet for creating auth witnesses. */
    private wallet;
    /** Gas settings for fee computation. */
    protected gasSettings: GasSettings;
    /** Token payment amount from the quote. */
    private aaPaymentAmount;
    /** Unix timestamp (seconds) when the quote expires. */
    private validUntil;
    /** 64-byte Schnorr signature from the operator. */
    private quoteSig;
    constructor(
    /** Address of the deployed FPCMultiAsset contract. */
    paymentContract: AztecAddress, 
    /** Address of the operator who receives token payment. */
    operatorAddress: AztecAddress, 
    /** Token address the user pays with (e.g. USDC). */
    acceptedAsset: AztecAddress, 
    /** The user's Aztec address (msg_sender). */
    sender: AztecAddress, 
    /** Wallet for creating auth witnesses. */
    wallet: BaseWallet, 
    /** Gas settings for fee computation. */
    gasSettings: GasSettings, 
    /** Token payment amount from the quote. */
    aaPaymentAmount: bigint, 
    /** Unix timestamp (seconds) when the quote expires. */
    validUntil: bigint, 
    /** 64-byte Schnorr signature from the operator. */
    quoteSig: number[]);
    getExecutionPayload(): Promise<ExecutionPayload>;
    getAsset(): Promise<AztecAddress>;
    getFeePayer(): Promise<AztecAddress>;
    getGasSettings(): GasSettings | undefined;
}
//# sourceMappingURL=quote_fee_payment_method.d.ts.map