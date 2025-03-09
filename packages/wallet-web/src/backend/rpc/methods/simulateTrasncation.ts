import { z } from "zod"
import { Fr, GasSettings } from "@aztec/circuits.js"
import { KernelAccountWalletWithKey } from "src/backend"
import { decodeFunctionCall } from "@shieldswap/wallet-sdk/internal"
import { FunctionCall, NoFeePaymentMethod } from "@aztec/aztec.js"
import { FunctionAbi, ABIParameter, encodeArguments, FunctionType } from "@aztec/foundation/abi"
import { AztecNode, TxSimulationResult } from "@aztec/circuit-types"
import { getTestAccounts } from "src/utils"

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
      }),
    ]),
    z.object({
      account: z.instanceof(KernelAccountWalletWithKey),
    }),
  )
  .implement(async ([requestParam], extraParams) => {
    console.log("aztec_call...")
    console.log("requestParam.from: ", requestParam.from)

    const { account } = extraParams
    console.log("account: ", account.getAddress().toString())

    const deserializedCalls = await Promise.all(
      requestParam.calls.map((x) => decodeFunctionCall(account, x)),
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

    const unconstrainedCalls = unconstrained.map(
      async ([call, index]) =>
        [
          await account.simulateUnconstrained(call.name, call.args, call.to, account.getAddress()),
          index,
        ] as const,
    )

    let simulatedTxPromise: Promise<TxSimulationResult> | undefined
    if (indexedCalls.length !== 0) {
      // temp solution: use obsidion deployer fpc to simulate tx
      // so as to avoid invoking passkey popup.
      const simulationAccount = (await getTestAccounts())[0]
      if (!simulationAccount) {
        throw new Error("simulationAccount not found")
      }
      const txRequest = await simulationAccount.createTxExecutionRequest({
        calls: indexedCalls.map(([call]) => call),
        fee: await getDefaultFee(simulationAccount),
      })
      simulatedTxPromise = simulationAccount.simulateTx(
        txRequest,
        true, // simulatePublic
        undefined, // TODO: use account.getAddress() when fixed https://github.com/AztecProtocol/aztec-packages/issues/11278
        true, // skipTxValidation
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
  })

async function getDefaultFee(aztecNode: Pick<AztecNode, "getCurrentBaseFees">) {
  return {
    gasSettings: GasSettings.default({
      maxFeesPerGas: await aztecNode.getCurrentBaseFees(),
    }),
    paymentMethod: new NoFeePaymentMethod(),
  }
}
