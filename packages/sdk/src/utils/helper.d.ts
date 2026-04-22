import { Account } from "@aztec/aztec.js/account";
import { TxReceipt } from "@aztec/stdlib/tx";
import { Fr } from "@aztec/aztec.js/fields";
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js";
import { TxSendResultMined } from "@aztec/aztec.js/contracts";
import type { FeePaymentMethod } from "@aztec/aztec.js/fee";
/**
 * Helper method to create an async transaction with immediate hash and delayed completion
 * @param initFn Function that initializes and sends the transaction
 * @param waitFn Function that processes the transaction result after waiting
 * @returns Object with txPromise and txHash promises
 */
export declare const createAsyncTransaction: <T, R>(initFn: () => Promise<T & {
    txHash: string;
}>, waitFn: (result: T & {
    txHash: string;
}) => Promise<R>) => {
    txPromise: Promise<R>;
    txHash: Promise<string>;
};
export declare function frArrayToBase64(ciphertext: Fr[]): string;
export declare function base64ToFrArray(base64: string): Fr[];
export declare const processBatch: <T, R>(batch: T[], processor: (item: T) => Promise<R>, batchNumber?: number) => Promise<R[]>;
export declare const isValidBool: (response: Fr[][]) => boolean;
export declare const sendEmptyTx: (wallet: ObsidionWallet, account: Account, feePaymentMethod?: FeePaymentMethod) => Promise<TxSendResultMined<TxReceipt>>;
export declare const sendEmptyTxs: (wallet: ObsidionWallet, account: Account, count: number, feePaymentMethod?: FeePaymentMethod) => Promise<void>;
/**
 * Retry a transaction wait operation multiple times with configurable options
 * @param fn The function to retry that returns a promise
 * @param options Configuration options including number of retries, delay between retries, etc.
 * @returns The result of the successful function call or undefined if all retries fail
 */
export declare const retryTransactionWait: <T>(fn: () => Promise<T>, options?: {
    maxRetries?: number;
    delayMs?: number;
    onError?: (error: any, attempt: number) => void;
    onRetry?: (attempt: number) => void;
}) => Promise<T | undefined>;
export declare const isNodeJS: () => boolean;
/**
 * Hash encrypted data and truncate to 112 bits (14 bytes)
 * @param encryptedData - Encrypted data to hash
 * @returns Truncated hash as hex string
 */
export declare function hashAndTruncate(encryptedData: Buffer): string;
//# sourceMappingURL=helper.d.ts.map