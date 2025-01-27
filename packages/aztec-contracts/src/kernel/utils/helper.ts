import { SentTx, TxReceipt } from "@aztec/aztec.js"
import { NoFeePaymentMethod } from "@aztec/aztec.js"
import { KernelAccountWalletWithKey } from "../KernelAccountWalletWithKey.js"
import { GasSettings } from "@aztec/circuits.js"

export const sendEmptyTx = async (wallet: KernelAccountWalletWithKey): Promise<TxReceipt> => {
  const txRequest = await wallet.createTxExecutionRequest({
    calls: [],
    fee: {
      paymentMethod: new NoFeePaymentMethod(),
      gasSettings: GasSettings.default({
        maxFeesPerGas: await wallet.getCurrentBaseFees(),
      }),
    },
  })

  const simulatedTx = await wallet.simulateTx(
    txRequest,
    true, // simulatePublic
  )

  const provenTx = await wallet.proveTx(txRequest, simulatedTx.privateExecutionResult)
  return await new SentTx(wallet, wallet.sendTx(provenTx.toTx())).getReceipt()
}
