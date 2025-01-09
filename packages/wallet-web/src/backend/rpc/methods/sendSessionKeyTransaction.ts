import { Fr, GasSettings } from "@aztec/circuits.js"
import { RpcRequestMap, serde, ExtraParams, SendSessionKeyTransactionParams } from "src/backend"
import { NoFeePaymentMethod, SentTx } from "@aztec/aztec.js"
import { getSessionKeyModule } from "src/utils/sessionKeyModule"
import { SessionKeyService } from "src/backend/services/SessionKeyService"

export async function sendSessionKeyTransaction(
  requestParam: Parameters<RpcRequestMap["aztec_sendSessionKeyTransaction"]>[0],
  extraParams: ExtraParams,
) {
  console.log("sendSessionKeyTransaction...")

  const { account, sessionId, pxe } = extraParams as SendSessionKeyTransactionParams

  console.log("account secret key: ", account.getSecretKey().toString())

  const sessionKeyModule = await getSessionKeyModule(pxe)
  console.log("sessionKeyModule: ", sessionKeyModule?.address.toString())
  if (!sessionKeyModule) {
    throw new Error("Session key module not found")
  }
  const sessionKeyService = new SessionKeyService(sessionKeyModule, account.getAddress().toString())
  await sessionKeyService.initialize()

  console.log("sessionId: ", sessionId)
  const sessionKeyInfo = await sessionKeyService.getSessionKeyInfo(sessionId)
  console.log("sessionKeyInfo: ", sessionKeyInfo)
  if (!sessionKeyInfo) {
    throw new Error("Session key info not found")
  }

  const sessionKeyAuthenticator = await sessionKeyService.getSessionKeyAuthenticator(sessionId)
  console.log("sessionKeyAuthenticator: ", sessionKeyAuthenticator?.getAddress().toString())
  if (!sessionKeyAuthenticator) {
    throw new Error("Session key authenticator not found")
  }

  // TODO: check if the session key module is installed
  // TODO: check if the session key is enabled

  const currentAuthenticator = account.getAuthenticator()
  await account.switchAuthenticator(sessionKeyAuthenticator)

  const call = await serde.FunctionCall.deserialize(requestParam.call)

  console.log("call: ", call.name)
  console.log("call: ", call.selector.toString())
  console.log("call: ", call.args)

  if (requestParam.authWitness) {
    const authWitRequest = Fr.fromString(requestParam.authWitness)
    await account.createAuthWit(authWitRequest)
  }

  // sign the tx
  const txRequest = await account.createTxExecutionRequest({
    calls: [call],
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

  account.switchAuthenticator(currentAuthenticator)

  console.log("txHashStr: ", txHashStr)
  return txHashStr
}
