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
