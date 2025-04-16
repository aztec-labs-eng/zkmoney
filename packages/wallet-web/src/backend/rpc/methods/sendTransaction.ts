import { z } from "zod"
import {
  AuthWitness,
  AztecAddress,
  Fr,
  SentTx,
  computeAuthWitMessageHash,
  createAztecNodeClient,
} from "@aztec/aztec.js"
import { FeeOptions } from "@aztec/entrypoints/interfaces"
import { ExecutionPayload } from "@aztec/entrypoints/payload"
import { decodeCapsules, decodeFunctionCall } from "@shieldswap/wallet-sdk/internal"
import { getPaymentOptions } from "src/utils/paymentOptions"
import { KernelAccountWalletWithKey, NetworkStorage } from "src/backend"
import { UIManager } from "../popupUIManager"
import { registerContracts } from "./registerContract"
import { assert } from "ts-essentials"
import { PXEService } from "@aztec/pxe/client/lazy"
import { TransactionQueueService } from "../../services/TransactionQueueService"
import { TransactionService } from "src/backend/services/TransactionService"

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
        skipTransactionQueue: z.boolean().optional(),
      }),
    ]),
    z.object({
      pxe: z.custom<PXEService>((val) => val instanceof PXEService),
      account: z.instanceof(KernelAccountWalletWithKey),
      uiManager: z.instanceof(UIManager),
      transactionQueueService: z.instanceof(TransactionQueueService),
    }),
  )
  .implement(async ([requestParam], extraParams) => {
    console.log("sendTransaction...")
    console.log("requestParam: ", requestParam)

    const { pxe, account, uiManager, transactionQueueService } = extraParams
    assert(account.getAddress().toString() === requestParam.from, "Invalid account")
    
    // Always enable transaction monitoring for the entire duration of this transaction
    TransactionService.enableMonitoring();
    
    // The skipQueue param is only honored for backward compatibility
    // and is ignored if the flag is false
    const skipQueue = requestParam.skipTransactionQueue === true;
    
    // Create a transaction in the queue
    let queueItemId: string | undefined
    if (!skipQueue) {
      // Try to get a better description based on the contract calls
      let description = "Transaction Processing";
      try {
        if (requestParam.calls.length > 0) {
          // If we have function calls, create a more descriptive message
          // Extract just the function name from the selector (which may be a hash)
          const functionName = requestParam.calls[0].selector.split('(')[0].replace(/[0-9]/g, ''); 
          
          // Capitalize and add spaces between camelCase words
          const readableName = functionName
            .replace(/([A-Z])/g, ' $1')
            .replace(/^./, (str) => str.toUpperCase())
            .trim();
            
          description = readableName || "Contract Interaction";
          
          // Add the contract address (shortened)
          const contractAddress = requestParam.calls[0].to;
          if (contractAddress) {
            const shortAddr = contractAddress.substring(0, 6) + '...' + 
                             contractAddress.substring(contractAddress.length - 4);
            description += ` (${shortAddr})`;
          }
          
          // If there are multiple calls, indicate that
          if (requestParam.calls.length > 1) {
            description += ` + ${requestParam.calls.length - 1} more`;
          }
        }
      } catch (e) {
        console.log("[sendTransaction] Error creating descriptive transaction name:", e);
        // Fall back to default description
      }
      
      console.log("[sendTransaction] Creating transaction queue item")
      queueItemId = transactionQueueService.addToQueue(
        description, 
        180000 // 3 minutes estimated time
      )
      console.log("[sendTransaction] Created queue item:", queueItemId)
      
      // Create a transaction record linked to this queue item
      console.log("[sendTransaction] Creating linked transaction record")
      TransactionService.createQueueLinkedTransaction(queueItemId);
      
      // Try to enhance transaction description with token information if available
      if (requestParam.calls.length > 0 && requestParam.calls[0].to) {
        // This will attempt to look up the token and update queue description if found
        TransactionService.enhanceTransactionDescription(queueItemId, requestParam.calls[0].to);
      }
    }

    try {
      //update queue status if available
      if(!skipQueue && queueItemId) {
        console.log("[sendTransaction] Updating queue status: pending")
        transactionQueueService.updateStatus(queueItemId, "pending", 5)
      }

      const contractsRegistered = requestParam.registerContracts.length > 0

      if (contractsRegistered) {
        console.time("registerContracts")
        const nodeUrl = NetworkStorage.getNetworkSync().nodeUrl
        const aztecNode = createAztecNodeClient(nodeUrl)
        await registerContracts(aztecNode, pxe as unknown as any, requestParam.registerContracts)
        console.timeEnd("registerContracts")
      }

      if (requestParam.authWitnesses.length > 0) {
        if(!skipQueue && queueItemId) {
          transactionQueueService.updateStatus(queueItemId, "signing", 10, undefined, undefined)
        }

        const authwitConfirmed = await uiManager.changeUIToConfirmAuthWit(
          { authWitnesses: requestParam.authWitnesses },
          account,
        )

        assert(authwitConfirmed, "User rejected auth witness")
      }

      const authWitRequests = await Promise.all(
        requestParam.authWitnesses.map(async (authWitness) => ({
          caller: AztecAddress.fromString(authWitness.caller),
          action: await decodeFunctionCall(pxe as unknown as any, authWitness.action),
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

      const calls = await Promise.all(requestParam.calls.map((x) => decodeFunctionCall(pxe as unknown as any, x)))

      const options = await getPaymentOptions(account)

      if(!skipQueue && queueItemId) {
        transactionQueueService.updateStatus(queueItemId, "signing", 20)
      }

      const signed = await uiManager.changeUIToSignTx({ requestParam }, account)
      assert(signed, "User rejected signature")

      await uiManager.updateLoadingStatus("signing")
      if (!skipQueue && queueItemId) {
        transactionQueueService.updateStatus(queueItemId, "signing", 30)
      }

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
      if (!skipQueue && queueItemId) {
        transactionQueueService.updateStatus(queueItemId, "simulating", 40)
      }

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
      if (!skipQueue && queueItemId) {
        transactionQueueService.updateStatus(queueItemId, "proving", 50)
      }

      const tx = await account.proveTx(txRequest, simulatedTx.privateExecutionResult)

      const confirmed = await uiManager.changeUIToConfirmTx({ requestParam }, account)
      assert(confirmed, "User rejected transaction")

      await uiManager.updateLoadingStatus("sending")
      if (!skipQueue && queueItemId) {
        transactionQueueService.updateStatus(queueItemId, "sending", 60)
      }

      await new Promise((resolve) => setTimeout(resolve, 1000))

      const txHash = await new SentTx(account, account.sendTx(tx.toTx())).getTxHash()
      const txHashStr = txHash.toString()

      // Update queue with success and include the txHash
      if (!skipQueue && queueItemId) {
        console.log("[sendTransaction] Transaction successful, updating queue status with txHash:", txHashStr)
        transactionQueueService.updateStatus(queueItemId, "success", 100, undefined, txHashStr)
      }

      // Ensure all transactions are properly marked as completed
      TransactionService.checkTransactionStatuses();

      console.log("txHashStr: ", txHashStr)
      return txHashStr
    } catch (e:any) {
      console.error("Error in sendTransaction: ", e)

      //update queue with error
      if(!skipQueue && queueItemId) {
        console.log("[sendTransaction] Transaction failed, updating queue status with error")
        transactionQueueService.updateStatus(queueItemId, "failed", 100, e.message)
      }

      throw e
    }
  })
