import { AccountWallet, FeeJuicePaymentMethod, Fr, SentTx, TxReceipt } from "@aztec/aztec.js"
import { SponsoredFeePaymentMethod } from "../../fee/sponsored_feepament_method.js"
import { GasSettings } from "@aztec/stdlib/gas"

export const sendEmptyTx = async (wallet: AccountWallet): Promise<TxReceipt> => {
  console.log("sendEmptyTx...")
  //const paymentMethod = await SponsoredFeePaymentMethod.new(wallet)
  const paymentMethod = await new FeeJuicePaymentMethod(wallet.getAddress())

  const txRequest = await wallet.createTxExecutionRequest({
    calls: [],
    fee: {
      paymentMethod,
      gasSettings: GasSettings.default({
        maxFeesPerGas: await wallet.getCurrentBaseFees(),
      }),
    },
    nonce: Fr.random(),
  })

  const simulatedTx = await wallet.simulateTx(
    txRequest,
    true, // simulatePublic
  )

  const provenTx = await wallet.proveTx(txRequest, simulatedTx.privateExecutionResult)
  return await new SentTx(wallet, wallet.sendTx(provenTx.toTx())).getReceipt()
}

export const sendEmptyTxs = async (wallet: AccountWallet, count: number) => {
  for (let i = 0; i < count; i++) {
    const currentBlock = await wallet.getBlockNumber()
    await sendEmptyTx(wallet)

    // Wait for block to increment
    while (true) {
      await new Promise((resolve) => setTimeout(resolve, 500)) // Wait 0.5 seconds
      const newBlock = await wallet.getBlockNumber()
      if (newBlock > currentBlock) {
        break
      }
    }
  }
}
