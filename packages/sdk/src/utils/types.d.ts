import { type AztecAddress } from "@aztec/stdlib/aztec-address";
import { JwtInput } from "../email/utils.js";
import { Fr } from "@aztec/aztec.js/fields";
import { TxReceipt } from "@aztec/stdlib/tx";
export declare enum AUTH_TYPE {
    WEB_AUTHN = 1,
    ECDSA_K256 = 2,
    SCHNORR = 3,
    MULTISIG = 4,
    DEV = 5,
    ECDSA_R256 = 6
}
export declare enum MODULE_ID {
    AUTH = 0,
    RECOVERY = 1,
    DELEGATE = 2
}
export interface EmailParams {
    emailRegistryAddr: AztecAddress;
    processedJwt: JwtInput;
}
/**
 * Base transaction result type with common fields
 */
export type BaseTransactionResult = {
    txHash: string;
    revertReason?: {
        functionErrorStack?: {
            functionSelector?: string;
        }[];
    };
};
/**
 * Email Registry transaction result
 */
export type EmailRegistryResult = BaseTransactionResult & {
    email: string;
};
/**
 * Identity Registry transaction result
 */
export type IdentityRegistryResult = BaseTransactionResult;
/**
 * Pay-to-Email transaction results
 */
export type PayToEmailSendResult = BaseTransactionResult & {
    email: string | null;
};
export type PayToEmailCreateResult = BaseTransactionResult & {
    payToEmailSecret: string;
    senderAddress: string;
    partialAddress: string;
    email: string;
};
export type PayToEmailClaimResult = BaseTransactionResult & {
    receipt: TxReceipt;
};
export type PayToEmailRefundResult = BaseTransactionResult;
/**
 * Service transaction promise types
 */
export type EmailTransactionResult = {
    txPromise: Promise<EmailRegistryResult>;
    txHash: Promise<string>;
};
export type EmailRemoveTransactionResult = {
    txPromise: Promise<BaseTransactionResult>;
    txHash: Promise<string>;
};
export type IdentityTransactionResult = {
    txPromise: Promise<IdentityRegistryResult>;
    txHash: Promise<string>;
};
export type PayToEmailSendTransactionResult = {
    txPromise: Promise<PayToEmailSendResult>;
    txHash: Promise<string>;
};
export type PayToEmailCreateTransactionResult = {
    txPromise: Promise<PayToEmailCreateResult>;
    txHash: Promise<string>;
    payToEmailSecret: string;
    senderAddress: string;
    partialAddress: string;
    email: string;
    tokenAddress: string;
    initHash: string;
    classID: string;
    ciphertext: Fr[];
};
export type PayToEmailClaimTransactionResult = {
    txPromise: Promise<PayToEmailClaimResult>;
    txHash: Promise<string>;
};
export type PayToEmailRefundTransactionResult = {
    txPromise: Promise<PayToEmailRefundResult>;
    txHash: Promise<string>;
};
export type TokenTransactionResult = {
    txPromise: Promise<BaseTransactionResult>;
    txHash: Promise<string>;
};
export type AutoShieldTransactionResult = {
    txPromise: Promise<BaseTransactionResult>;
    txHash: Promise<string>;
};
export type RecoveryTransactionResult = {
    txPromise: Promise<BaseTransactionResult>;
    txHash: Promise<string>;
};
export type AccountTransactionResult = {
    txPromise: Promise<BaseTransactionResult>;
    txHash: Promise<string>;
};
/**
 * ZKP Escrow transaction results
 */
export type PaylinkZKPNameCreateResult = BaseTransactionResult & {
    paylinkSecret: string;
    senderAddress: string;
    partialAddress: string;
    firstName: string;
    lastName: string;
    tokenAddress: string;
    nameHash: string;
};
export type PaylinkZKPNameClaimResult = BaseTransactionResult & {
    receipt: import("@aztec/aztec.js/tx").TxReceipt;
};
export type PaylinkZKPNameRefundResult = BaseTransactionResult;
export type PaylinkZKPNameCreateTransactionResult = {
    txPromise: Promise<PaylinkZKPNameCreateResult>;
    txHash: Promise<string>;
    paylinkSecret: string;
    senderAddress: string;
    partialAddress: string;
    firstName: string;
    lastName: string;
    tokenAddress: string;
    nameHash: string;
};
export type PaylinkZKPNameClaimTransactionResult = {
    txPromise: Promise<PaylinkZKPNameClaimResult>;
    txHash: Promise<string>;
};
export type PaylinkZKPNameRefundTransactionResult = {
    txPromise: Promise<PaylinkZKPNameRefundResult>;
    txHash: Promise<string>;
};
/**
 * Paylink Twitter transaction results
 */
export type PaylinkTwitterRefundResult = BaseTransactionResult;
export type PaylinkTwitterRefundTransactionResult = {
    txPromise: Promise<PaylinkTwitterRefundResult>;
    txHash: Promise<string>;
};
//# sourceMappingURL=types.d.ts.map