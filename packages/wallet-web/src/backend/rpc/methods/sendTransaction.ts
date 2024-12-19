import { PublicFeePaymentMethod } from "@aztec/aztec.js"
import { PXE } from "@aztec/circuit-types"
import { Fr, GasFees, GasSettings } from "@aztec/circuits.js"
import { AztecAddress } from "@aztec/circuits.js"
import { type FeeOptions } from "@aztec/aztec.js/entrypoint"
import {
  RpcRequestMap,
  WebAuthnService,
  AccountStorage,
  getKernelAccountWalletWithKey,
  WebauthnModuleContract,
  serde,
} from "src/backend"
import { getSecretKeyFromLocalStorage } from "src/hooks"
import { getTestAccounts } from "src/utils"
import { FeeJuicePaymentMethod, NoFeePaymentMethod } from "@aztec/aztec.js"

export async function sendTransaction(
  pxe: PXE,
  accountStorage: AccountStorage,
  [requestParam]: Parameters<RpcRequestMap["aztec_sendTransaction"]>,
) {
  console.log("sendTransaction...")
  const { SentTx } = await import("@aztec/aztec.js")

  const webAuthnModule = await getWebAuthnModule(pxe)
  const webAuthnService = new WebAuthnService(webAuthnModule, accountStorage)
  const webAuthnAuthenticator = await webAuthnService.getWebAuthnAuthenticator()
  if (!webAuthnAuthenticator) {
    throw new Error("WebAuthn authenticator not found")
  }

  const currentAccount = accountStorage.getCurrentAccount()
  console.log("currentAccount: ", currentAccount)

  if (!currentAccount) {
    throw new Error("No accounts found")
  }

  const credentialId = currentAccount.signKeyConfig.webauthnData.credentialId
  const secretKey = getSecretKeyFromLocalStorage(credentialId)

  if (!secretKey) {
    throw new Error("Secret key not found")
  }

  let encryptionKey = Fr.fromString(secretKey)

  console.log("encryptionKey: ", encryptionKey.toString())

  const account = await getKernelAccountWalletWithKey(
    pxe,
    encryptionKey,
    webAuthnAuthenticator,
    421,
  )

  console.log("account: ", account.getAddress().toString())

  // TODO: show user what auth wits he signs
  const authWitRequests = await Promise.all(
    requestParam.authWitnesses.map((hash) => Fr.fromString(hash)),
  )

  const calls = await Promise.all(
    requestParam.calls.map((x: any) => serde.FunctionCall.deserialize(x)),
  )

  // approve auth witnesses
  for (const authWitRequest of authWitRequests) {
    await account.createAuthWit(authWitRequest)
  }

  //add the fee sponsoring here.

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

  // wait 30 seconds
  // await new Promise((resolve) => setTimeout(resolve, 30000))

  console.log("txHashStr: ", txHashStr)
  return txHashStr
}

const getWebAuthnModule = async (pxe: PXE) => {
  console.log("getWebAuthnModule...")
  const storedWebAuthnModule = localStorage.getItem("webauthn_module")
  console.log("storedWebAuthnModule: ", storedWebAuthnModule)

  const deployer = (await getTestAccounts(pxe))[0]

  if (storedWebAuthnModule) {
    try {
      const _webAuthnModule = await WebauthnModuleContract.at(
        AztecAddress.fromString(storedWebAuthnModule),
        deployer,
      )
      return _webAuthnModule
    } catch (error) {
      throw new Error("WebAuthn module not found")
    }
  } else {
    throw new Error("WebAuthn module not found in local storage")
  }
}
