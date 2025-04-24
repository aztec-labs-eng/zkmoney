import { z } from "zod"
import {
  AuthWitness,
  AztecAddress,
  Fr,
  SentTx,
  computeAuthWitMessageHash,
  createAztecNodeClient,
  PXE,
} from "@aztec/aztec.js"
import { FeeOptions } from "@aztec/entrypoints/interfaces"
import { ExecutionPayload } from "@aztec/entrypoints/payload"
import { decodeCapsules, decodeFunctionCall } from "@nemi-fi/wallet-sdk/internal"
import { getPaymentOptions } from "src/utils/paymentOptions"
import { KernelAccountWalletWithKey, NetworkStorage } from "src/backend"
import { UIManager } from "../popupUIManager"
import { registerContracts } from "./registerContract"
import { assert } from "ts-essentials"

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
        capsules: z
          .array(
            z.object({
              contract: z.string(),
              storageSlot: z.string(),
              data: z.array(z.string()),
            }),
          )
          .optional()
          .default([]),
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
      }),
    ]),
    z.object({
      // pxe: z.any(),
      // account: z.instanceof(KernelAccountWalletWithKey),
      accountPromise: z.instanceof(Promise<{ pxe: PXE; account: KernelAccountWalletWithKey }>),
      uiManager: z.instanceof(UIManager),
    }),
  )
  .implement(async ([requestParam], extraParams) => {
    // 1555.61 ms
    console.log("sendTransaction...")
    console.log("requestParam: ", requestParam)

    // const { pxe, account, uiManager } = extraParams
    const { accountPromise, uiManager } = extraParams
    assert(accountPromise, "Account promise not provided")

    try {
      if (requestParam.authWitnesses.length > 0) {
        const authwitConfirmed = await uiManager.changeUIToConfirmAuthWit(
          { authWitnesses: requestParam.authWitnesses },
          // account,
        )

        assert(authwitConfirmed, "User rejected auth witness")
      }

      console.timeEnd("initPopup")
      // const signed = await uiManager.changeUIToSignTx({ requestParam }, account)
      const signed = await uiManager.changeUIToSignTx({ requestParam })
      assert(signed, "User rejected signature")

      // todo: await accountPromise here.
      await uiManager.updateLoadingStatus("loading")
      const { pxe, account } = await accountPromise

      assert(account.getAddress().toString() === requestParam.from, "Invalid account")

      const contractsRegistered = requestParam.registerContracts.length > 0

      if (contractsRegistered) {
        await uiManager.updateLoadingStatus("registering")
        // await uiManager.updateInitializationStatus("registering")

        const nodeUrl = NetworkStorage.getNetworkSync().nodeUrl
        const aztecNode = createAztecNodeClient(nodeUrl)
        await registerContracts(aztecNode, pxe, requestParam.registerContracts)
      }

      const authWitRequests = await Promise.all(
        requestParam.authWitnesses.map(async (authWitness) => ({
          caller: AztecAddress.fromString(authWitness.caller),
          action: await decodeFunctionCall(pxe, authWitness.action),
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

      const calls = await Promise.all(requestParam.calls.map((x) => decodeFunctionCall(pxe, x)))

      const options = await getPaymentOptions(pxe)
      console.log("options: ", options)

      await uiManager.updateLoadingStatus("signing")

      const payload = new ExecutionPayload(
        calls,
        requestHashes.map((requestHash) => new AuthWitness(requestHash, [])),
        await decodeCapsules(requestParam.capsules ?? []),
      )

      // creating authwit for the tx hash, optionally along with non-tx msg hashes
      const txRequest = await account.createTxExecutionRequest(
        payload,
        options.fee as FeeOptions,
        {},
      )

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

      const tx = await account.proveTx(txRequest, simulatedTx.privateExecutionResult)

      // const confirmed = await uiManager.changeUIToConfirmTx({ requestParam }, account)
      const confirmed = await uiManager.changeUIToConfirmTx({ requestParam })
      assert(confirmed, "User rejected transaction")

      await uiManager.updateLoadingStatus("sending")
      await new Promise((resolve) => setTimeout(resolve, 1000))

      const txHash = await new SentTx(pxe, account.sendTx(tx.toTx())).getTxHash()
      const txHashStr = txHash.toString()

      console.log("txHashStr: ", txHashStr)
      return txHashStr
    } catch (e) {
      console.error("Error in sendTransaction: ", e)
      throw e
    }
  })
