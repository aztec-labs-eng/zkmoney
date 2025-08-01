import { z } from "zod"
import {
  ABIParameter,
  createAztecNodeClient,
  decodeFromAbi,
  encodeArguments,
  Fr,
  FunctionAbi,
  FunctionCall,
  FunctionType,
  PXE,
  Wallet,
} from "@aztec/aztec.js"
import { decodeFunctionCall, getContractFunctionAbiFromPxe } from "@nemi-fi/wallet-sdk/internal"
import { ObsidionAccountWalletWithKey, NetworkStorage } from "src/backend"
import { registerContracts } from "./registerContract"
import { assert } from "ts-essentials"
import { validateChain } from "./validateChain"
import { registerSenders } from "./registerSenders"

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
      account: z.instanceof(ObsidionAccountWalletWithKey),
    }),
  )
  .implement(async ([requestParam], extraParams) => {
    console.log("aztec_call...")

    validateChain(requestParam.chainId)

    const { pxe, account } = extraParams
    console.log("account: ", account.getAddress().toString())
    console.log("requestParam.from: ", requestParam.from)

    assert(
      account.getAddress().toString() === requestParam.from,
      `Account address mismatch: ${account.getAddress().toString()} !== ${
        requestParam.from
      }. Caller account doesn't match the current account in the wallet.`,
    )

    try {
      const nodeUrl = NetworkStorage.getNetworkSync().nodeUrl
      const aztecNode = createAztecNodeClient(nodeUrl)

      const contractsRegistered = requestParam.registerContracts.length > 0
      if (contractsRegistered) {
        await registerContracts(aztecNode, pxe, requestParam.registerContracts)
      }

      const sendersRegistered = requestParam.registerSenders.length > 0
      if (sendersRegistered) {
        await registerSenders(pxe, requestParam.registerSenders)
      }

      const deserializedCalls = await Promise.all(
        requestParam.calls.map((x) => decodeFunctionCall(pxe, x)),
      )

      console.log("deserializedCalls: ", deserializedCalls)

      const utility: [FunctionCall, number][] = []

      deserializedCalls.forEach((call, index) => {
        if (call.type === FunctionType.UTILITY) {
          utility.push([call, index])
        }
      })

      console.log("utility: ", utility)

      const unconstrainedCalls = utility.map(async ([call, index]) => {
        const result = await simulateUtilityEncoded(pxe, account, call)
        return [result, index] as const
      })

      const results = await Promise.all(unconstrainedCalls)
      console.log("unconstrainedCalls: ", results)
      return results.map((result) => result.map((x) => x.toString()))
    } catch (e) {
      console.error("Error in simulateTransaction: ", e)
      throw e
    }
  })

async function simulateUtilityEncoded(pxe: PXE, account: Wallet, call: FunctionCall) {
  // TODO: remove encoding logic when fixed https://github.com/AztecProtocol/aztec-packages/issues/11275
  const fnAbi = await getContractFunctionAbiFromPxe(pxe, call.to, call.selector)
  let argsIndex = 0
  const decodedArgs = fnAbi.parameters.map((fnAbiParam) => {
    let currentArgs: Fr[] = []
    if (fnAbiParam.type.kind === "array") {
      currentArgs = call.args.slice(argsIndex, argsIndex + fnAbiParam.type.length)

      argsIndex += fnAbiParam.type.length
    } else {
      currentArgs = [call.args[argsIndex]!]
      argsIndex++
    }
    return decodeFromAbi([fnAbiParam.type], currentArgs)
  })
  assert(
    argsIndex === call.args.length,
    `argsIndex & length mismatch: ${argsIndex} !== ${call.args.length}`,
  )
  const { result: decodedResult } = await account.simulateUtility(
    call.name,
    decodedArgs,
    call.to,
    undefined,
    account.getAddress(),
  )

  const firstReturnType = call.returnTypes[0]
  const isTuple = firstReturnType?.kind === "tuple"
  if (isTuple) {
    call.returnTypes = firstReturnType.fields
  }
  const paramsAbi: ABIParameter[] = call.returnTypes.map((type, i) => ({
    type,
    name: `result${i}`,
    visibility: "public",
  }))
  const result = encodeArguments(
    { parameters: paramsAbi } as FunctionAbi,
    isTuple || firstReturnType?.kind === "array"
      ? [decodedResult]
      : Array.isArray(decodedResult)
      ? decodedResult
      : [decodedResult],
  )
  return result
}
