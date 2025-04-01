import { z } from "zod"
import {
  ABIParameter,
  AccountWallet,
  createAztecNodeClient,
  decodeFromAbi,
  encodeArguments,
  FeeJuicePaymentMethod,
  Fr,
  FunctionAbi,
  FunctionCall,
  FunctionType,
} from "@aztec/aztec.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { TxSimulationResult } from "@aztec/stdlib/tx"
import { decodeFunctionCall, getContractFunctionAbiFromPxe } from "@shieldswap/wallet-sdk/internal"
import { KernelAccountWalletWithKey, NetworkStorage } from "src/backend"
import { getObsidionDeployer } from "src/utils"
import { registerContracts } from "./registerContract"
import { ExecutionPayload } from "@aztec/entrypoints/payload"
import { PXEService } from "@aztec/pxe/client/lazy"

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
      pxe: z.custom<PXEService>((val) => val instanceof PXEService),
      account: z.instanceof(KernelAccountWalletWithKey),
    }),
  )
  .implement(async ([requestParam], extraParams) => {
    console.log("aztec_call...")
    console.log("requestParam.from: ", requestParam.from)

    const { pxe, account } = extraParams
    console.log("account: ", account.getAddress().toString())

    try {
      const contractsRegistered = requestParam.registerContracts.length > 0
      if (contractsRegistered) {
        console.time("registerContracts")
        const nodeUrl = NetworkStorage.getNetworkSync().nodeUrl
        const aztecNode = createAztecNodeClient(nodeUrl)
        await registerContracts(aztecNode, pxe, requestParam.registerContracts)
        console.timeEnd("registerContracts")
      }

      const deserializedCalls = await Promise.all(
        requestParam.calls.map((x) => decodeFunctionCall(pxe, x)),
      )

      console.log("deserializedCalls: ", deserializedCalls)
      const { indexedCalls, unconstrained } = deserializedCalls.reduce<{
        /** Keep track of the number of private calls to retrieve the return values */
        privateIndex: 0
        /** Keep track of the number of public calls to retrieve the return values */
        publicIndex: 0
        /** The public and private function calls in the batch */
        indexedCalls: [FunctionCall, number, number][]
        /** The unconstrained function calls in the batch. */
        unconstrained: [FunctionCall, number][]
      }>(
        (acc, current, index) => {
          if (current.type === FunctionType.UNCONSTRAINED) {
            acc.unconstrained.push([current, index])
          } else {
            acc.indexedCalls.push([
              current,
              index,
              current.type === FunctionType.PRIVATE ? acc.privateIndex++ : acc.publicIndex++,
            ])
          }
          return acc
        },
        {
          indexedCalls: [],
          unconstrained: [],
          publicIndex: 0,
          privateIndex: 0,
        },
      )

      const unconstrainedCalls = unconstrained.map(async ([call, index]) => {
        const fnAbi = await getContractFunctionAbiFromPxe(pxe, call.to, call.selector)
        return [
          await account.simulateUnconstrained(
            call.name,
            call.args.map((arg, i) => decodeFromAbi([fnAbi.parameters[i]!.type], [arg])),
            call.to,
            [],
            account.getAddress(),
          ),
          index,
        ] as const
      })

      let simulatedTxPromise: Promise<TxSimulationResult> | undefined
      if (indexedCalls.length !== 0) {
        // temp solution: use obsidion deployer fpc to simulate tx
        // so as to avoid invoking passkey popup.
        const simulationAccount = await getObsidionDeployer(pxe)
        if (!simulationAccount) {
          throw new Error("simulationAccount not found")
        }

        const payload = new ExecutionPayload(
          indexedCalls.map(([call]) => call),
          [],
          [],
        )

        const txRequest = await simulationAccount.createTxExecutionRequest(
          payload,
          await getDefaultFee(simulationAccount),
          {},
        )
        simulatedTxPromise = account.simulateTx(
          txRequest,
          true, // simulatePublic
          undefined, // TODO: use account.getAddress() when fixed https://github.com/AztecProtocol/aztec-packages/issues/11278
          false,
        )
      }

      const [unconstrainedResults, simulatedTx] = await Promise.all([
        Promise.all(unconstrainedCalls),
        simulatedTxPromise,
      ])

      const results: Fr[][] = []

      for (const [result, index] of unconstrainedResults) {
        // TODO: remove encoding logic when fixed https://github.com/AztecProtocol/aztec-packages/issues/11275
        let returnTypes = deserializedCalls[index]!.returnTypes
        if (returnTypes.length === 1 && returnTypes[0]?.kind === "tuple") {
          returnTypes = returnTypes[0]!.fields
        }
        const paramsAbi: ABIParameter[] = returnTypes.map((type, i) => ({
          type,
          name: `result${i}`,
          visibility: "public",
        }))
        const encoded = encodeArguments(
          { parameters: paramsAbi } as FunctionAbi,
          Array.isArray(result) ? result : [result],
        )
        results[index] = encoded
      }
      if (simulatedTx) {
        for (const [call, callIndex, resultIndex] of indexedCalls) {
          // As account entrypoints are private, for private functions we retrieve the return values from the first nested call
          // since we're interested in the first set of values AFTER the account entrypoint
          // For public functions we retrieve the first values directly from the public output.
          const rawReturnValues =
            call.type == FunctionType.PRIVATE
              ? simulatedTx.getPrivateReturnValues()?.nested?.[resultIndex]?.values
              : simulatedTx.getPublicReturnValues()[resultIndex]?.values
          results[callIndex] = rawReturnValues ?? []
        }
      }
      console.log("results: ", results)
      return results.map((result) => result.map((x) => x.toString()))
    } catch (e) {
      console.error("Error in simulateTransaction: ", e)
      throw e
    }
  })

async function getDefaultFee(wallet: AccountWallet) {
  return {
    gasSettings: GasSettings.default({
      maxFeesPerGas: await wallet.getCurrentBaseFees(),
    }),
    paymentMethod: new FeeJuicePaymentMethod(wallet.getAddress()),
  }
}
