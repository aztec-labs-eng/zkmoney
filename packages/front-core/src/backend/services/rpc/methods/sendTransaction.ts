import { z } from "zod"
// import {
//   AuthWitness,
//   AztecAddress,
//   Fr,
//   SentTx,
//   computeAuthWitMessageHash,
//   createAztecNodeClient,
//   PXE,
// } from "@aztec/aztec.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { createAztecNodeClient } from "@aztec/stdlib/interfaces/client"
import { PXE } from "@aztec/pxe/client/lazy"
import { ExecutionPayload } from "@aztec/entrypoints/payload"
// import { decodeCapsules, decodeFunctionCall } from "@nemi-fi/wallet-sdk/internal"
import { ObsidionAccountWithSecretKey, QueueStatus } from "@obsidion/sdk"
import { AccountStorage, NetworkStorage } from "src/backend"
import { UIManager } from "../UIManager"
import { registerContracts } from "./registerContract"
import { assert } from "ts-essentials"
import { TransactionStatus, ContractCallTransaction } from "src/types"
import { validateChain } from "./validateChain"
import { AuthWitness, computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { Fr } from "@aztec/aztec.js/fields"
import { FeeOptions } from "@aztec/aztec.js/wallet"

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
        chainId: z.string(),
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
      pxeInitPromise: z.instanceof(Promise<PXE>),
      accountPromise: z.instanceof(Promise<ObsidionAccountWithSecretKey>),
      uiManager: z.instanceof(UIManager),
    }),
  )
  .implement(async ([requestParam], extraParams) => {
    console.log("sendTransaction...")
    console.log("requestParam: ", requestParam)

    await validateChain(requestParam.chainId)

    const { pxeInitPromise, accountPromise, uiManager } = extraParams
    assert(accountPromise, "Account promise not provided")

    try {
      if (requestParam.authWitnesses.length > 0) {
        const authwitConfirmed = await uiManager.changeUIToConfirmAuthWit({
          authWitnesses: requestParam.authWitnesses,
        })

        assert(authwitConfirmed, "User rejected auth witness")
      }

      const contractsRegistered = requestParam.registerContracts.length > 0
      let registerContractPromise

      if (contractsRegistered) {
        const nodeUrl = (await NetworkStorage.get().getNetwork()).nodeUrl
        const aztecNode = createAztecNodeClient(nodeUrl)
        registerContractPromise = registerContracts(
          aztecNode,
          pxeInitPromise,
          requestParam.registerContracts,
        )
      }

      const signResult = await uiManager.changeUIToSignTx({ requestParam })
      assert(signResult, "User rejected signature")
      await uiManager.updateLoadingStatus("loading")

      const pxe = await pxeInitPromise

      const account = await accountPromise

      assert(
        account.getAddress().toString() === requestParam.from,
        `Account address mismatch: ${account.getAddress().toString()} !== ${
          requestParam.from
        }. Caller account doesn't match the current account in the wallet.`,
      )

      await uiManager.updateLoadingStatus("registering")
      await registerContractPromise

      await uiManager.updateLoadingStatus("signing")

      // const authWitRequests = await Promise.all(
      //   requestParam.authWitnesses.map(async (authWitness) => ({
      //     caller: AztecAddress.fromString(authWitness.caller),
      //     action: await decodeFunctionCall(pxe, authWitness.action),
      //   })),
      // )

      // // approve auth witnesses
      // const requestHashes: Fr[] = []
      // for (const authWitRequest of authWitRequests) {
      //   const requestHash = await computeAuthWitMessageHash(authWitRequest, {
      //     chainId: account.getChainId(),
      //     version: account.getVersion(),
      //   })

      //   requestHashes.push(requestHash)
      // }

      // const calls = await Promise.all(requestParam.calls.map((x) => decodeFunctionCall(pxe, x)))

      //   const options = await getPaymentOptions(account.getAddress(), false)
      //   console.log("options: ", options)

      //   const payload = new ExecutionPayload(
      //     calls,
      //     requestHashes.map((requestHash) => new AuthWitness(requestHash, [])),
      //     await decodeCapsules(requestParam.capsules ?? []),
      //   )

      //   // creating authwit for the tx hash, optionally along with non-tx msg hashes
      //   const txRequest = await account.createTxExecutionRequest(payload, options.fee.gasSettings, {})

      //   await uiManager.updateLoadingStatus("simulating")

      //   const simulatedTx = await account.simulateTx(
      //     txRequest,
      //     true, // simulatePublic
      //   )

      //   // This data might be useful later on for other info to display on the popup
      //   // beyond just the fees
      //   await uiManager.simulationCompleted(simulatedTx)

      //   const daFees =
      //     simulatedTx.gasUsed.totalGas.daGas *
      //     (options.fee?.gasSettings?.maxFeesPerGas?.feePerDaGas
      //       ? Number(options.fee.gasSettings.maxFeesPerGas.feePerDaGas)
      //       : 0)
      //   const l2Fees =
      //     simulatedTx.gasUsed.totalGas.l2Gas *
      //     (options.fee?.gasSettings?.maxFeesPerGas?.feePerL2Gas
      //       ? Number(options.fee.gasSettings.maxFeesPerGas.feePerL2Gas)
      //       : 0)

      //   await uiManager.feesEstimated({ daFees, l2Fees })

      //   await uiManager.updateLoadingStatus("proving")

      //   const tx = await account.proveTx(txRequest, simulatedTx.privateExecutionResult)

      //   const confirmed = await uiManager.changeUIToConfirmTx({ requestParam })
      //   assert(confirmed, "User rejected transaction")

      //   await uiManager.updateLoadingStatus("sending")
      //   await new Promise((resolve) => setTimeout(resolve, 1000))

      //   const txHash = await new SentTx(pxe, async () => account.sendTx(await tx.toTx())).getTxHash()
      //   const txHashStr = txHash.toString()

      //   console.log("txHashStr: ", txHashStr)

      //   // Add transaction to account storage
      //   await Promise.all(
      //     calls.map(async (call) =>
      //       addTransactionToAccount(
      //         txHashStr,
      //         requestParam.from,
      //         call.to.toString(),
      //         call.name,
      //         "pending",
      //       ),
      //     ),
      //   )

      //   return txHashStr
    } catch (e) {
      console.error("Error in sendTransaction: ", e)
      throw e
    }
  })

const addTransactionToAccount = async (
  txHash: string,
  from: string,
  to: string,
  functionName: string,
  status: TransactionStatus,
) => {
  const account = await AccountStorage.get().getCurrentAccount()
  assert(account, "No account selected")

  const transaction: ContractCallTransaction = {
    action: "contract_call",
    txHash,
    from,
    to,
    functionName,
    status,
    timestamp: Date.now(),
    // Optional fields that can be added later through monitoring
    queueId: undefined,
    detailedStatus: status === QueueStatus.PENDING ? QueueStatus.MINING : undefined,
    progress: 0,
    startTime: Date.now(),
    description: "Contract Call",
  }

  // Add transaction to the account's transactions array
  account.transactions.push(transaction)

  // Update the account in storage
  await AccountStorage.get().updateAccount(account.completeAddress, account)

  console.log("Added contract call transaction to account:", {
    txHash,
    from,
    to,
    status,
  })
}
