import { z } from "zod"
import { KernelAccountWalletWithKey, NetworkStorage } from "src/backend"
import { decodeFunctionCall } from "@shieldswap/wallet-sdk/internal"
import {
  AuthWitness,
  AztecAddress,
  Fr,
  IntentAction,
  SentTx,
  computeAuthWitMessageHash,
  createAztecNodeClient,
} from "@aztec/aztec.js"
// import { IntentAction } from "node_modules/@aztec/aztec.js/dest/utils/authwit"
import { getPaymentOptions } from "src/utils/paymentOptions"
import { FeeOptions } from "@aztec/aztec.js/entrypoint"
import { UIManager } from "../popupUIManager"
import { assert } from "ts-essentials"
import { registerContracts } from "./registerContract"
import { CAPSULE_SLOT } from "@obsidion/kernel/dist/src/kernel/utils"

// TODO: display function name on popup: still unsure how to do but most likely possible.
// TODO: store tx data in localstorage, i.e. ContractCall
// TODO: show network fee in Fee Juice

export const sendTransaction = z
  .function()
  .args(
    z.tuple([
      z.object({
        from: z.string(),
        calls: z.array(
          z.object({
            to: z.string(),
            selector: z.string(),
            args: z.array(z.string()),
          }),
        ),
        authWitnesses: z.array(
          z.object({
            caller: z.string(),
            action: z.object({
              to: z.string(),
              selector: z.string(),
              args: z.array(z.string()),
            }),
          }),
        ),
        registerContracts: z
          .array(
            z.object({
              address: z.string(),
              instance: z
                .object({
                  version: z.string(),
                  salt: z.string(),
                  deployer: z.string(),
                  originalContractClassId: z.string(),
                  currentContractClassId: z.string(),
                  initializationHash: z.string(),
                  publicKeys: z.string(),
                })
                .optional(),
              artifact: z
                .union([
                  z.object({
                    type: z.literal("url"),
                    url: z.string(),
                  }),
                  z.object({
                    type: z.literal("literal"),
                    literal: z.object({}).passthrough(),
                  }),
                ])
                .optional(),
            }),
          )
          .optional()
          .default([]),
        capsules: z.array(z.array(z.string())).optional().default([]),
      }),
    ]),
    z.object({
      account: z.instanceof(KernelAccountWalletWithKey),
      uiManager: z.instanceof(UIManager),
    }),
  )
  .implement(async ([requestParam], extraParams) => {
    console.log("sendTransaction...")
    console.log("requestParam: ", requestParam)

    const { account, uiManager } = extraParams
    assert(account.getAddress().toString() === requestParam.from, "Invalid account")

    try {
      const contractsRegistered = requestParam.registerContracts.length > 0

      if (contractsRegistered) {
        console.time("registerContracts")
        const nodeUrl = NetworkStorage.getNetworkSync().nodeUrl
        const aztecNode = createAztecNodeClient(nodeUrl)
        await registerContracts(aztecNode, account, requestParam.registerContracts)
        console.timeEnd("registerContracts")
      }

      if (requestParam.authWitnesses.length > 0) {
        const authwitConfirmed = await uiManager.changeUIToConfirmAuthWit(
          { authWitnesses: requestParam.authWitnesses },
          account,
        )

        assert(authwitConfirmed, "User rejected auth witness")
      }

      const authWitRequests: IntentAction[] = await Promise.all(
        requestParam.authWitnesses.map(async (authWitness) => ({
          caller: AztecAddress.fromString(authWitness.caller),
          action: await decodeFunctionCall(account, authWitness.action),
        })),
      )

      // approve auth witnesses
      const requestHashes: Fr[] = []
      for (const authWitRequest of authWitRequests) {
        const requestHash = await computeAuthWitMessageHash(authWitRequest, {
          chainId: account.getChainId(),
          version: account.getVersion(),
        })
        requestHashes.push(requestHash)
      }

      const calls = await Promise.all(requestParam.calls.map((x) => decodeFunctionCall(account, x)))

      const options = await getPaymentOptions(account)

      const signed = await uiManager.changeUIToSignTx({ requestParam }, account)
      assert(signed, "User rejected signature")

      await uiManager.updateLoadingStatus("signing")

      // creating authwit for the tx hash, optionally along with non-tx msg hashes
      const { txRequest, appPayloadHash, feePayloadHash } =
        await account.createTxExecutionRequestWithAuthwit({
          calls: calls,
          fee: options.fee as FeeOptions,
          authWitnesses: requestHashes.map((requestHash) => new AuthWitness(requestHash, [])),
        })

      // pad requestHashes to 4
      while (requestHashes.length < 4) {
        requestHashes.push(Fr.ONE)
      }

      if (requestHashes.length > 0) {
        // await account.addCapsule([appPayloadHash, feePayloadHash, ...requestHashes])
        await account.storeCapsule(account.getAddress(), new Fr(CAPSULE_SLOT), [
          appPayloadHash,
          feePayloadHash,
          ...requestHashes,
        ])
      }

      await uiManager.updateLoadingStatus("simulating")

      const simulatedTx = await account.simulateTx(
        txRequest,
        true, // simulatePublic
      )

      // This data might be useful later on for other info to display on the popup
      // beyond just the fees
      await uiManager.simulationCompleted(simulatedTx)

      const daFees =
        simulatedTx.gasUsed.totalGas.daGas *
        (options.fee?.gasSettings?.maxFeesPerGas?.feePerDaGas?.toNumber() ?? 0)
      const l2Fees =
        simulatedTx.gasUsed.totalGas.l2Gas *
        (options.fee?.gasSettings?.maxFeesPerGas?.feePerL2Gas?.toNumber() ?? 0)

      await uiManager.feesEstimated({ daFees, l2Fees })

      await uiManager.updateLoadingStatus("proving")
      // await new Promise((resolve) => setTimeout(resolve, 3000))
      const tx = await account.proveTx(txRequest, simulatedTx.privateExecutionResult)

      const confirmed = await uiManager.changeUIToConfirmTx({ requestParam }, account)
      assert(confirmed, "User rejected transaction")

      await uiManager.updateLoadingStatus("sending")
      await new Promise((resolve) => setTimeout(resolve, 1000))

      const txHash = await new SentTx(account, account.sendTx(tx.toTx())).getTxHash()
      const txHashStr = txHash.toString()

      console.log("txHashStr: ", txHashStr)
      return txHashStr
    } catch (e) {
      console.error("Error in sendTransaction: ", e)
      throw e
    }
  })
