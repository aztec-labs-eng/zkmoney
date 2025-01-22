import { AztecAddress, GasSettings } from "@aztec/circuits.js"
import { RpcRequestMap, SendTransactionParams, ExtraParams, decodeFunctionCall } from "src/backend"
import { NoFeePaymentMethod, SentTx } from "@aztec/aztec.js"
import { IntentAction } from "node_modules/@aztec/aztec.js/dest/utils/authwit"

export async function sendTransaction(
  [requestParam]: Parameters<RpcRequestMap["aztec_sendTransaction"]>,
  extraParams: ExtraParams,
) {
  console.log("sendTransaction...")

  const { account } = extraParams as SendTransactionParams

  const authWitRequests: IntentAction[] = await Promise.all(
    requestParam.authWitnesses.map(async (authWitness) => ({
      caller: AztecAddress.fromString(authWitness.caller),
      action: await decodeFunctionCall(account, authWitness.action),
    })),
  )
  const calls = await Promise.all(requestParam.calls.map((x) => decodeFunctionCall(account, x)))

  // approve auth witnesses
  for (const authWitRequest of authWitRequests) {
    await account.createAuthWit(authWitRequest)
  }

  // sign the tx
  const txRequest = await account.createTxExecutionRequest({
    calls: calls,
    fee: {
      paymentMethod: new NoFeePaymentMethod(),
      gasSettings: GasSettings.default({
        maxFeesPerGas: await account.getCurrentBaseFees(),
      }),
    },
  })

  const simulatedTx = await account.simulateTx(
    txRequest,
    true, // simulatePublic
  )

  const tx = await account.proveTx(txRequest, simulatedTx.privateExecutionResult)

  const txHash = await new SentTx(account, account.sendTx(tx.toTx())).getTxHash()
  const txHashStr = txHash.toString()

  console.log("txHashStr: ", txHashStr)
  return txHashStr
}
