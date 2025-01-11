import { AztecAddress, CompleteAddress, Fq, Fr, FunctionSelector } from "@aztec/circuits.js"
import {
  RpcRequestMap,
  ExtraParams,
  AddSessionKeyParams,
  SessionKeyAuthenticator,
  SessionKeyModuleContract,
  KernelAccountWalletWithKey,
} from "src/backend"
import { BatchCall, FieldsOf, FunctionCall, Schnorr, TxReceipt, TxStatus } from "@aztec/aztec.js"
import { getSessionKeyModule } from "src/utils/sessionKeyModule"
import { SessionKeyInfo, SessionKeyService } from "src/backend/services/SessionKeyService"

export async function addSessionKey(
  [requestParam]: Parameters<RpcRequestMap["aztec_add_session_key"]>,
  extraParams: ExtraParams,
) {
  console.log("addSessionKey...")

  const { account, pxe, accountStorage } = extraParams as AddSessionKeyParams

  console.log("0")

  const currentAccount = accountStorage.getCurrentAccount()
  if (!currentAccount) {
    throw new Error("Current account not found")
  }
  console.log("0.5")
  console.log("requestParam: ", requestParam)
  console.log("from : ", requestParam.from)

  const currentAztecAdddressStr = CompleteAddress.fromString(
    currentAccount.address,
  ).address.toString()
  console.log("0.6: ", currentAztecAdddressStr)

  if (requestParam.from !== currentAztecAdddressStr) {
    throw new Error("Current account's address is different from the one provided `from`")
  }

  console.log("1")

  const sessionKeyModule = await getSessionKeyModule(pxe)
  if (!sessionKeyModule) {
    throw new Error("Session key module not found")
  }
  console.log("2")

  const sessionKeyService = new SessionKeyService(sessionKeyModule, currentAztecAdddressStr)
  await sessionKeyService.initialize()
  console.log("3")

  // generate schnorr X private keys where X is the number of targets
  const schnorrPrivateKeys = Array.from({ length: requestParam.targets.length }, () => Fq.random())

  console.log("4")

  if (requestParam.targets.length != requestParam.selectors.length) {
    throw new Error("Targets and selectors length mismatch")
  }

  const sessionKeyInfoLength = requestParam.targets.length

  console.log("5")

  const sessionKeyInfos: SessionKeyInfo[] = []
  for (let i = 0; i < sessionKeyInfoLength; i++) {
    const sessionKeyInfo: SessionKeyInfo = {
      targetContract: requestParam.targets[i],
      schnorrPrivateKey: schnorrPrivateKeys[i].toString(),
      selector: requestParam.selectors[i],
    }
    sessionKeyInfos.push(sessionKeyInfo)
  }
  console.log("6")
  console.log("sessionKeyInfos: ", sessionKeyInfos)

  let isInstalled = false
  try {
    isInstalled = await account.getIsAuthneticatorInstalled(sessionKeyModule.address)
  } catch (e) {
    console.log("error: ", e)
  }

  console.log("isInstalled: ", isInstalled)

  const calls: FunctionCall[] = []

  if (!isInstalled) {
    const sessionKeyAuthenticator = new SessionKeyAuthenticator(sessionKeyModule.address, {
      target: AztecAddress.fromString(sessionKeyInfos[0].targetContract),
      key: schnorrPrivateKeys[0],
      selector: Fr.fromString(sessionKeyInfos[0].selector),
    })

    console.log("8")

    // if (sessionKeyInfoLength > 1) {
    calls.push((await account.installAuthenticator(sessionKeyAuthenticator, true)) as FunctionCall)
    // } else {
    //   const tx = (await account.installAuthenticator(
    //     sessionKeyAuthenticator,
    //   )) as FieldsOf<TxReceipt>
    //   console.log("tx: ", tx)
    //   if (tx.status !== TxStatus.SUCCESS) {
    //     throw new Error("Failed to install session key authenticator")
    //   }
    // }
  }

  console.log("9")
  console.log("sessionKeyInfos: ", sessionKeyInfos)

  for (let i = isInstalled ? 0 : 1; i < sessionKeyInfoLength; i++) {
    console.log("i: ", i)
    const schnorrPublicKey = new Schnorr().computePublicKey(
      Fq.fromString(sessionKeyInfos[i].schnorrPrivateKey),
    )

    const sessionID = await sessionKeyService.getSessionId(
      sessionKeyInfos[i].targetContract,
      sessionKeyInfos[i].selector,
      currentAztecAdddressStr,
    )

    console.log("sessionID: ", sessionID)

    try {
      const sessionKey = await sessionKeyModule
        .withWallet(account)
        .methods.is_session_key_initialized(account.getAddress(), Fr.fromString(sessionID))
        .simulate()

      console.log("sessionKey: ", sessionKey)

      if (sessionKey) {
        console.log("sessionKey already exists")
        continue
      }
    } catch (e) {
      console.log("error: ", e)
    }

    // await addNewSessionKey(
    //   account,
    //   sessionKeyModule,
    //   sessionKeyInfos[i],
    //   schnorrPublicKey.x,
    //   schnorrPublicKey.y,
    // )
    calls.push(
      sessionKeyModule.methods
        .add_new_session_key(
          AztecAddress.fromString(sessionKeyInfos[i].targetContract),
          BigInt(sessionKeyInfos[i].selector),
          schnorrPublicKey.x,
          schnorrPublicKey.y,
        )
        .request(),
    )
  }

  const tx = await new BatchCall(account, calls).send().wait()
  if (tx.status !== TxStatus.SUCCESS) {
    throw new Error("Failed to install session key authenticator")
  }

  const sessionIDs = await sessionKeyService.setSessionKeyInfos(sessionKeyInfos)
  console.log("sessionIDs: ", sessionIDs)

  return sessionIDs
}

async function getAddNewSessionKeyCalls(
  wallet: KernelAccountWalletWithKey,
  sessionKeyModule: SessionKeyModuleContract,
  sessionKeyInfo: SessionKeyInfo,
  pubkeyX: Fr,
  pubkeyY: Fr,
) {
  const tx = await sessionKeyModule
    .withWallet(wallet)
    .methods.add_new_session_key(
      AztecAddress.fromString(sessionKeyInfo.targetContract),
      BigInt(sessionKeyInfo.selector),
      pubkeyX,
      pubkeyY,
    )
    .send()
    .wait()
  if (tx.status !== TxStatus.SUCCESS) {
    throw new Error("Failed to install session key authenticator")
  }
}

// async function addNewSessionKey(
//   wallet: KernelAccountWalletWithKey,
//   sessionKeyModule: SessionKeyModuleContract,
//   sessionKeyInfo: SessionKeyInfo,
//   pubkeyX: Fr,
//   pubkeyY: Fr,
// ) {
//   const tx = await sessionKeyModule
//     .withWallet(wallet)
//     .methods.add_new_session_key(
//       AztecAddress.fromString(sessionKeyInfo.targetContract),
//       BigInt(sessionKeyInfo.selector),
//       pubkeyX,
//       pubkeyY,
//     )
//     .send()
//     .wait()
//   if (tx.status !== TxStatus.SUCCESS) {
//     throw new Error("Failed to install session key authenticator")
//   }
// }
