import { getSponsoredFeePaymentMethod } from "../feePaymentMethod/index.js";
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice";
import { Fr } from "@aztec/aztec.js/fields";
import { sha256 } from "@aztec/foundation/crypto/sha256";
/**
 * Helper method to create an async transaction with immediate hash and delayed completion
 * @param initFn Function that initializes and sends the transaction
 * @param waitFn Function that processes the transaction result after waiting
 * @returns Object with txPromise and txHash promises
 */
export const createAsyncTransaction = (initFn, waitFn) => {
    // Execute initialization once and store result
    const initPromise = initFn();
    // Chain the promises for the full result
    const promiseChain = initPromise.then(waitFn);
    // Create txHash promise from initPromise
    const txHashPromise = initPromise.then((result) => result.txHash);
    // Mark txHash as handled to prevent unhandled rejection warnings
    // when initPromise fails - the error will still be propagated through txPromise
    txHashPromise.catch(() => { });
    // Return both promises
    return {
        txPromise: promiseChain,
        txHash: txHashPromise,
    };
};
// Example: ciphertext: Fr[]
export function frArrayToBase64(ciphertext) {
    const bytes = Buffer.concat(ciphertext.map((fr) => Buffer.from(fr.toBuffer())));
    return bytes.toString("base64");
}
export function base64ToFrArray(base64) {
    const bytes = Buffer.from(base64, "base64");
    if (bytes.length % 32 !== 0) {
        throw new Error("Invalid ciphertext length");
    }
    const frs = [];
    for (let i = 0; i < bytes.length; i += 32) {
        const chunk = bytes.slice(i, i + 32);
        frs.push(Fr.fromBuffer(chunk));
    }
    return frs;
}
// Helper function to process a batch of addresses with a given processor function
export const processBatch = async (batch, processor, batchNumber) => {
    const results = await Promise.all(batch.map(processor));
    if (batchNumber !== undefined) {
        console.log(`Batch ${batchNumber} processing completed`);
    }
    return results;
};
export const isValidBool = (response) => {
    if (response.toString() === "0x0000000000000000000000000000000000000000000000000000000000000001") {
        return true;
    }
    else {
        return false;
    }
};
let feeJuiceContract;
export const sendEmptyTx = async (wallet, account, feePaymentMethod) => {
    console.log("sendEmptyTx...");
    const paymentMethod = feePaymentMethod ?? (await getSponsoredFeePaymentMethod(wallet.pxe));
    if (!feeJuiceContract) {
        const feeJuiceAddr = (await wallet.node.getNodeInfo()).protocolContractAddresses.feeJuice;
        feeJuiceContract = FeeJuiceContract.at(feeJuiceAddr, wallet);
    }
    return await feeJuiceContract.methods.check_balance(0n).send({
        from: account.getAddress(),
        fee: {
            paymentMethod,
        },
    });
};
export const sendEmptyTxs = async (wallet, account, count, feePaymentMethod) => {
    for (let i = 0; i < count; i++) {
        const currentBlock = await wallet.node.getBlockNumber();
        await sendEmptyTx(wallet, account, feePaymentMethod);
        // Wait for block to increment
        while (true) {
            await new Promise((resolve) => setTimeout(resolve, 500)); // Wait 0.5 seconds
            const newBlock = await wallet.node.getBlockNumber();
            if (newBlock > currentBlock) {
                break;
            }
        }
    }
};
/**
 * Retry a transaction wait operation multiple times with configurable options
 * @param fn The function to retry that returns a promise
 * @param options Configuration options including number of retries, delay between retries, etc.
 * @returns The result of the successful function call or undefined if all retries fail
 */
export const retryTransactionWait = async (fn, options = {}) => {
    const { maxRetries = 10, delayMs = 1000, onError = (error, attempt) => console.log(`Attempt ${attempt} failed:`, error), onRetry = (attempt) => console.log(`Retrying... Attempt ${attempt + 1}/${maxRetries}`), } = options;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
        try {
            return await fn();
        }
        catch (error) {
            onError(error, attempt + 1);
            if (attempt < maxRetries - 1) {
                onRetry(attempt);
                if (delayMs > 0) {
                    await new Promise((resolve) => setTimeout(resolve, delayMs));
                }
            }
        }
    }
    return undefined;
};
// Check for React Native or browser environments first, since process can be polyfilled
// TODO: this is ugly, need to find a better way to detect the environment
export const isNodeJS = () => {
    const isReactNative = typeof navigator !== "undefined" && navigator.product === "ReactNative";
    const isBrowser = typeof window !== "undefined" && !isReactNative;
    const isNodeJS = !isReactNative && !isBrowser;
    return isNodeJS;
};
/**
 * Hash encrypted data and truncate to 112 bits (14 bytes)
 * @param encryptedData - Encrypted data to hash
 * @returns Truncated hash as hex string
 */
export function hashAndTruncate(encryptedData) {
    const hash = sha256(encryptedData);
    // Truncate to 112 bits (14 bytes)
    const truncated = hash.subarray(0, 14);
    return truncated.toString("hex");
}
//# sourceMappingURL=helper.js.map