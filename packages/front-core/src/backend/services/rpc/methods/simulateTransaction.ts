import { z } from "zod"
import {
  ABIParameter,
  encodeArguments,
  FunctionAbi,
  FunctionType,
  isBoundedVecStruct,
} from "@aztec/stdlib/abi"
import { GasSettings } from "@aztec/stdlib/gas"
import { ExecutionPayload } from "@aztec/entrypoints/payload"
import { TxSimulationResult } from "@aztec/stdlib/tx"
// import { decodeFunctionCall, getContractFunctionAbiFromPxe } from "@nemi-fi/wallet-sdk/internal"
import { ObsidionAccountWithSecretKey } from "@obsidion/sdk"
import { NetworkStorage } from "src/backend"
import { registerContracts } from "./registerContract"
import { validateChain } from "./validateChain"
import { registerSenders } from "./registerSenders"
import { assert } from "ts-essentials"
import { createAztecNodeClient } from "@aztec/stdlib/interfaces/client"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { BaseWallet } from "@aztec/aztec.js/wallet"

export const simulateTransaction = z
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
        registerSenders: z.array(z.string()),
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
      pxe: z.any(),
      account: z.instanceof(ObsidionAccountWithSecretKey),
    }),
  )
  .implement(async ([requestParam], extraParams) => {
    console.log("aztec_call...")

    await validateChain(requestParam.chainId)

    const { pxe, account } = extraParams
    console.log("account: ", account.getAddress().toString())
    console.log("requestParam.from: ", requestParam.from)

    assert(
      account.getAddress().toString() === requestParam.from,
      `Account address mismatch: ${account.getAddress().toString()} !== ${
        requestParam.from
      }. Caller account doesn't match the current account in the wallet.`,
    )

    // try {
    //   const nodeUrl = (await NetworkStorage.get().getNetwork()).nodeUrl
    //   const aztecNode = createAztecNodeClient(nodeUrl)

    //   const contractsRegistered = requestParam.registerContracts.length > 0
    //   if (contractsRegistered) {
    //     await registerContracts(aztecNode, pxe, requestParam.registerContracts)
    //   }

    //   const sendersRegistered = requestParam.registerSenders.length > 0
    //   if (sendersRegistered) {
    //     await registerSenders(pxe, requestParam.registerSenders)
    //   }

    //   const deserializedCalls = await Promise.all(
    //     requestParam.calls.map((x) => decodeFunctionCall(pxe, x)),
    //   )

    //   console.log("deserializedCalls: ", deserializedCalls)

    //   const { indexedCalls, unconstrained } = deserializedCalls.reduce<{
    //     /** Keep track of the number of private calls to retrieve the return values */
    //     privateIndex: 0
    //     /** Keep track of the number of public calls to retrieve the return values */
    //     publicIndex: 0
    //     /** The public and private function calls in the batch */
    //     indexedCalls: [FunctionCall, number, number][]
    //     /** The unconstrained function calls in the batch. */
    //     unconstrained: [FunctionCall, number][]
    //   }>(
    //     (acc, current, index) => {
    //       if (current.type === FunctionType.UTILITY) {
    //         acc.unconstrained.push([current, index])
    //       } else {
    //         acc.indexedCalls.push([
    //           current,
    //           index,
    //           current.type === FunctionType.PRIVATE ? acc.privateIndex++ : acc.publicIndex++,
    //         ])
    //       }
    //       return acc
    //     },
    //     {
    //       indexedCalls: [],
    //       unconstrained: [],
    //       publicIndex: 0,
    //       privateIndex: 0,
    //     },
    //   )

    //   const unconstrainedCalls = unconstrained.map(async ([call, index]) => {
    //     const result = await simulateUtilityEncoded(pxe, account, call)
    //     return [result, index] as const
    //   })

    //   let simulatedTxPromise: Promise<TxSimulationResult> | undefined

    //   if (indexedCalls.length !== 0) {
    //     const payload = new ExecutionPayload(
    //       indexedCalls.map(([call]) => call),
    //       [],
    //       [],
    //     )

    //     const txRequest = await account.createTxExecutionRequest(
    //       payload,
    //       await getDefaultFee(account, undefined),
    //       {},
    //     )
    //     simulatedTxPromise = account.simulateTx(
    //       txRequest,
    //       true, // simulatePublic
    //       true,
    //       true,
    //     )
    //   }

    //   const [unconstrainedResults, simulatedTx] = await Promise.all([
    //     Promise.all(unconstrainedCalls),
    //     simulatedTxPromise,
    //   ])

    //   const results: Fr[][] = []

    //   for (const [result, index] of unconstrainedResults) {
    //     results[index] = result
    //   }
    //   if (simulatedTx) {
    //     for (const [call, callIndex, resultIndex] of indexedCalls) {
    //       // As account entrypoints are private, for private functions we retrieve the return values from the first nested call
    //       // since we're interested in the first set of values AFTER the account entrypoint
    //       // For public functions we retrieve the first values directly from the public output.
    //       const rawReturnValues =
    //         call.type == FunctionType.PRIVATE
    //           ? simulatedTx.getPrivateReturnValues()?.nested?.[
    //               resultIndex + 1 // +1 to skip the account entrypoint
    //             ]?.values
    //           : simulatedTx.getPublicReturnValues()[resultIndex]?.values
    //       results[callIndex] = rawReturnValues ?? []
    //     }
    //   }
    //   return results.map((result) => result.map((x) => x.toString()))
    // } catch (e) {
    //   console.error("Error in simulateTransaction: ", e)
    //   throw e
    // }
  })

// async function simulateUtilityEncoded(pxe: PXE, account: Wallet, call: FunctionCall) {
//   // TODO: remove encoding logic when fixed https://github.com/AztecProtocol/aztec-packages/issues/11275
//   const fnAbi = await getContractFunctionAbiFromPxe(pxe, call.to, call.selector)
//   let argsIndex = 0
//   const decodedArgs = fnAbi.parameters.map((fnAbiParam) => {
//     let currentArgs: Fr[] = []
//     if (fnAbiParam.type.kind === "array") {
//       currentArgs = call.args.slice(argsIndex, argsIndex + fnAbiParam.type.length)

//       argsIndex += fnAbiParam.type.length
//     } else {
//       currentArgs = [call.args[argsIndex]!]
//       argsIndex++
//     }
//     return decodeFromAbi([fnAbiParam.type], currentArgs)
//   })
//   assert(
//     argsIndex === call.args.length,
//     `argsIndex & length mismatch: ${argsIndex} !== ${call.args.length}`,
//   )
//   let { result: decodedResult } = await account.simulateUtility(
//     call.name,
//     decodedArgs,
//     call.to,
//     undefined,
//     account.getAddress(),
//   )

//   const firstReturnType = call.returnTypes[0]

//   const isTuple = firstReturnType?.kind === "tuple"
//   if (isTuple) {
//     call.returnTypes = firstReturnType.fields
//   }

//   const isVec = firstReturnType && isBoundedVecStruct(firstReturnType)
//   if (isVec) {
//     const boundedVec = decodedResult as { storage: Array<any>; len: bigint }
//     decodedResult = [boundedVec.storage, boundedVec.len]
//   }

//   const paramsAbi: ABIParameter[] = call.returnTypes.map((type, i) => ({
//     type,
//     name: `result${i}`,
//     visibility: "public",
//   }))

//   const result = encodeArguments(
//     { parameters: paramsAbi } as FunctionAbi,
//     (isTuple || isVec) && Array.isArray(decodedResult) ? decodedResult : [decodedResult],
//   )
//   return result
// }

// async function getDefaultFee(account: BaseWallet, paymentMethod: FeePaymentMethod | undefined) {
//   paymentMethod ??= new FeeJuicePaymentMethod(account.getAddress())
//   return {
//     gasSettings: GasSettings.default({
//       maxFeesPerGas: (await account.getCurrentBaseFees()).mul(2n), // TODO: find a better fee strategy
//     }),
//     paymentMethod,
//   }
// }
