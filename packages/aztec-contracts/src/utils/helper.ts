import { AccountWallet, Fr, PXE, SentTx, TxReceipt } from "@aztec/aztec.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { getSponsoredFeePaymentMethod } from "../fee/index.js"


 /**
   * Helper method to create an async transaction with immediate hash and delayed completion
   * @param initFn Function that initializes and sends the transaction
   * @param waitFn Function that processes the transaction result after waiting
   * @returns Object with txPromise and txHash promises
   */
export const createAsyncTransaction = <T, R>(
  initFn: () => Promise<T & { txHash: string }>,
  waitFn: (result: T & { txHash: string }) => Promise<R>
): { 
  txPromise: Promise<R>,
  txHash: Promise<string> 
} => {
  // Execute initialization once and store result
  const initPromise = initFn();

  // Chain the promises for the full result
  const promiseChain = initPromise.then(waitFn);

  // Return both promises
  return { 
    txPromise: promiseChain,
    txHash: initPromise.then(result => result.txHash)
  }
}

export const isValidBool = (response: Fr[][]): boolean => {
  if (response.toString() === "0x0000000000000000000000000000000000000000000000000000000000000001") {
    return true
  } else {
    return false
  }
}


export const sendEmptyTx = async (wallet: AccountWallet, pxe: PXE): Promise<TxReceipt> => {
  console.log("sendEmptyTx...")

  const paymentMethod = await getSponsoredFeePaymentMethod(pxe)
  const txRequest = await wallet.createTxExecutionRequest(
    {
      calls: [],
      authWitnesses: [],
      capsules: [],
      extraHashedArgs: [],
    },
    {
      paymentMethod,
      gasSettings: GasSettings.default({
        maxFeesPerGas: await wallet.getCurrentBaseFees(),
      }),
    },
    {
      nonce: Fr.random(),
    },
  )

  const simulatedTx = await wallet.simulateTx(
    txRequest,
    true, // simulatePublic
  )

  const provenTx = await wallet.proveTx(txRequest, simulatedTx.privateExecutionResult)
  return await new SentTx(wallet, wallet.sendTx(provenTx.toTx())).getReceipt()
}

export const sendEmptyTxs = async (wallet: AccountWallet, pxe: PXE, count: number) => {
  for (let i = 0; i < count; i++) {
    const currentBlock = await pxe.getBlockNumber()
    await sendEmptyTx(wallet, pxe)

    // Wait for block to increment
    while (true) {
      await new Promise((resolve) => setTimeout(resolve, 500)) // Wait 0.5 seconds
      const newBlock = await pxe.getBlockNumber()
      if (newBlock > currentBlock) {
        break
      }
    }
  }
}

/**
 * Retry a transaction wait operation multiple times with configurable options
 * @param fn The function to retry that returns a promise
 * @param options Configuration options including number of retries, delay between retries, etc.
 * @returns The result of the successful function call or undefined if all retries fail
 */
export const retryTransactionWait = async <T>(
  fn: () => Promise<T>,
  options: {
    maxRetries?: number;
    delayMs?: number;
    onError?: (error: any, attempt: number) => void;
    onRetry?: (attempt: number) => void;
  } = {}
): Promise<T | undefined> => {
  const {
    maxRetries = 10,
    delayMs = 1000,
    onError = (error, attempt) => console.log(`Attempt ${attempt} failed:`, error),
    onRetry = (attempt) => console.log(`Retrying... Attempt ${attempt + 1}/${maxRetries}`)
  } = options;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      onError(error, attempt + 1);
      
      if (attempt < maxRetries - 1) {
        onRetry(attempt);
        if (delayMs > 0) {
          await new Promise(resolve => setTimeout(resolve, delayMs));
        }
      }
    }
  }
  
  return undefined;
}

/**
 * @deprecated Use retryTransactionWait instead for more control over retry behavior
 * Simple retry function that attempts to execute a function multiple times
 * @param fn The function to retry
 * @param n Maximum number of retry attempts
 * @returns The result of the successful function call or undefined if all retries fail
 */
export const retryWait = async <T>(fn: () => Promise<T>, n: number = 3): Promise<T | undefined> => {
  return retryTransactionWait(fn, { 
    maxRetries: n,
    delayMs: 0,
    onError: (error) => console.log("error: ", error)
  });
}
