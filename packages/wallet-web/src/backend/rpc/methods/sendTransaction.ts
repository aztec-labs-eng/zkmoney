import { AztecAddress } from "@aztec/circuits.js"
import { SendTransactionParams, ExtraParams } from "src/backend"
import { type RpcRequestMap, decodeFunctionCall } from "@shieldswap/wallet-sdk/internal"
import { SentTx } from "@aztec/aztec.js"
import { IntentAction } from "node_modules/@aztec/aztec.js/dest/utils/authwit"
import { getPaymentOptions } from "src/utils/paymentOptions"
import { FeeOptions } from "@aztec/aztec.js/entrypoint"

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

  const options = await getPaymentOptions(account)

  // sign the tx
  const txRequest = await account.createTxExecutionRequest({
    calls: calls,
    fee: options.fee as FeeOptions,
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
