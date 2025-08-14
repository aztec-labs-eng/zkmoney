import { z } from "zod"
import {
  ABIParameter,
  AbiType,
  createAztecNodeClient,
  decodeFromAbi,
  FeeJuicePaymentMethod,
  FeePaymentMethod,
  Fr,
  FunctionAbi,
  FunctionCall,
  FunctionType,
  isFunctionSelectorStruct,
  isWrappedFieldStruct,
  PXE,
  Wallet,
} from "@aztec/aztec.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { ExecutionPayload } from "@aztec/entrypoints/payload"
import { TxSimulationResult } from "@aztec/stdlib/tx"
import { decodeFunctionCall, getContractFunctionAbiFromPxe } from "@nemi-fi/wallet-sdk/internal"
import { ObsidionAccountWalletWithKey, NetworkStorage } from "src/backend"
import { registerContracts } from "./registerContract"
import { validateChain } from "./validateChain"
import { registerSenders } from "./registerSenders"
import { assert } from "ts-essentials"
import { isAddressStruct, isBoundedVecStruct } from "@aztec/stdlib/abi"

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
          if (current.type === FunctionType.UTILITY) {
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
        const result = await simulateUtilityEncoded(pxe, account, call)
        return [result, index] as const
      })

      let simulatedTxPromise: Promise<TxSimulationResult> | undefined

      if (indexedCalls.length !== 0) {
        const payload = new ExecutionPayload(
          indexedCalls.map(([call]) => call),
          [],
          [],
        )

        const txRequest = await account.createTxExecutionRequest(
          payload,
          await getDefaultFee(account, undefined),
          {},
        )
        simulatedTxPromise = account.simulateTx(
          txRequest,
          true, // simulatePublic
          true,
          true,
        )
      }

      const [unconstrainedResults, simulatedTx] = await Promise.all([
        Promise.all(unconstrainedCalls),
        simulatedTxPromise,
      ])

      const results: Fr[][] = []

      for (const [result, index] of unconstrainedResults) {
        results[index] = result
      }
      if (simulatedTx) {
        for (const [call, callIndex, resultIndex] of indexedCalls) {
          // As account entrypoints are private, for private functions we retrieve the return values from the first nested call
          // since we're interested in the first set of values AFTER the account entrypoint
          // For public functions we retrieve the first values directly from the public output.
          const rawReturnValues =
            call.type == FunctionType.PRIVATE
              ? simulatedTx.getPrivateReturnValues()?.nested?.[
                  resultIndex + 1 // +1 to skip the account entrypoint
                ]?.values
              : simulatedTx.getPublicReturnValues()[resultIndex]?.values
          results[callIndex] = rawReturnValues ?? []
        }
      }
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

  console.log("decodedResult: ", decodedResult)

  console.log("call: ", call)
  // 1) Snapshot the array of kinds right away
  console.log(
    "kinds@log",
    call.returnTypes.map((t) => t.kind),
  )
  const firstReturnType = call.returnTypes[0]
  console.log("firstReturnType: ", firstReturnType)
  const isTuple = firstReturnType?.kind === "tuple"
  console.log("isTuple: ", isTuple)
  if (isTuple) {
    call.returnTypes = firstReturnType.fields
    console.log("call.returnTypes: ", call.returnTypes)
  }
  const paramsAbi: ABIParameter[] = call.returnTypes.map((type, i) => ({
    type,
    name: `result${i}`,
    visibility: "public",
  }))
  console.log("paramsAbi: ", paramsAbi)

  console.log("firstReturnType?.kind === 'array': ", firstReturnType?.kind === "array")
  console.log("isTuple && Array.isArray(decodedResult): ", isTuple && Array.isArray(decodedResult))
  const result = encodeArguments(
    { parameters: paramsAbi } as FunctionAbi,
    isTuple && Array.isArray(decodedResult) ? decodedResult : [decodedResult],
  )
  console.log("result: ", result)
  return result
}

async function getDefaultFee(account: Wallet, paymentMethod: FeePaymentMethod | undefined) {
  paymentMethod ??= new FeeJuicePaymentMethod(account.getAddress())
  return {
    gasSettings: GasSettings.default({
      maxFeesPerGas: (await account.getCurrentBaseFees()).mul(2n), // TODO: find a better fee strategy
    }),
    paymentMethod,
  }
}

/**
 * Encodes arguments for a function call.
 * Missing support for integer and string.
 */
class ArgumentEncoder {
  private flattened: Fr[] = []

  constructor(private abi: FunctionAbi, private args: any[]) {}

  static typeSize(abiType: AbiType): number {
    switch (abiType.kind) {
      case "field":
      case "boolean":
      case "integer":
        return 1
      case "string":
        return abiType.length
      case "array":
        return abiType.length * ArgumentEncoder.typeSize(abiType.type)
      case "struct":
        return abiType.fields.reduce((acc, field) => acc + ArgumentEncoder.typeSize(field.type), 0)
      case "tuple":
        return abiType.fields.reduce((acc, field) => acc + ArgumentEncoder.typeSize(field), 0)
      default: {
        const exhaustiveCheck: never = abiType
        throw new Error(`Unhandled abi type: ${exhaustiveCheck}`)
      }
    }
  }

  /**
   * Encodes a single argument from the given type to field.
   * @param abiType - The abi type of the argument.
   * @param arg - The value to encode.
   * @param name - Name.
   */
  private encodeArgument(abiType: AbiType, arg: any, name?: string) {
    console.log("encodeArgument: ", abiType, arg, name)
    if (arg === undefined || arg == null) {
      throw new Error(`Undefined argument ${name ?? "unnamed"} of type ${abiType.kind}`)
    }
    switch (abiType.kind) {
      case "field":
        console.log("field: ", arg)
        if (typeof arg === "number") {
          console.log("number: ", arg)
          this.flattened.push(new Fr(BigInt(arg)))
        } else if (typeof arg === "bigint") {
          console.log("bigint: ", arg)
          this.flattened.push(new Fr(arg))
        } else if (typeof arg === "string") {
          console.log("string: ", arg)
          this.flattened.push(Fr.fromString(arg))
        } else if (typeof arg === "boolean") {
          console.log("boolean: ", arg)
          this.flattened.push(new Fr(arg ? 1n : 0n))
        } else if (typeof arg === "object") {
          console.log("object: ", arg)
          if (Buffer.isBuffer(arg)) {
            console.log("buffer: ", arg)
            this.flattened.push(Fr.fromBuffer(arg))
          } else if (typeof arg.toField === "function") {
            console.log("toField: ", arg)
            this.flattened.push(arg.toField())
          } else if (typeof arg.value === "string") {
            console.log("value: ", arg)
            this.flattened.push(Fr.fromHexString(arg.value))
          } else {
            console.log("error: ", arg)
            throw new Error(`Argument for ${name} cannot be serialized to a field`)
          }
        } else {
          throw new Error(`Invalid argument "${arg}" of type ${abiType.kind}`)
        }
        break
      case "boolean":
        console.log("boolean: ", arg)
        this.flattened.push(new Fr(arg ? 1n : 0n))
        break
      case "array":
        console.log("array: ", arg)
        for (let i = 0; i < abiType.length; i += 1) {
          this.encodeArgument(abiType.type, arg[i], `${name}[${i}]`)
        }
        break
      case "string":
        console.log("string: ", arg)
        for (let i = 0; i < abiType.length; i += 1) {
          // If the string is shorter than the defined length, pad it with 0s.
          const toInsert = i < arg.length ? BigInt((arg as string).charCodeAt(i)) : 0n
          this.flattened.push(new Fr(toInsert))
        }
        break
      case "struct": {
        console.log("struct: ", arg)
        // If the type defines the encoding to noir, we use it
        if (arg.encodeToNoir !== undefined) {
          this.flattened.push(...arg.encodeToNoir())
          break
        }

        // If the abi expects a struct like { address: Field } and the supplied arg does not have
        // an address field in it, we try to encode it as if it were a field directly.
        const isAddress = isAddressStruct(abiType)
        if (isAddress && typeof arg.address === "undefined" && typeof arg.inner === "undefined") {
          this.encodeArgument({ kind: "field" }, arg, `${name}.inner`)
          break
        }
        // Or if the supplied argument does have an address field in it, like a CompleteAddress,
        // we encode it directly as a field.
        if (isAddress && typeof arg.address !== "undefined") {
          this.encodeArgument({ kind: "field" }, arg.address, `${name}.address`)
          break
        }
        if (isFunctionSelectorStruct(abiType)) {
          this.encodeArgument(
            { kind: "integer", sign: "unsigned", width: 32 },
            arg.value ?? arg,
            `${name}.inner`,
          )
          break
        }
        if (isWrappedFieldStruct(abiType)) {
          console.log("isWrappedFieldStruct: ", arg)
          this.encodeArgument({ kind: "field" }, arg.inner ?? arg, `${name}.inner`)
          break
        }
        if (isBoundedVecStruct(abiType)) {
          console.log("isBoundedVecStruct: ", arg)
          this.#encodeBoundedVec(abiType, arg, name)
          break
        }

        for (const field of abiType.fields) {
          console.log("field: ", field)
          this.encodeArgument(field.type, arg[field.name], `${name}.${field.name}`)
        }
        break
      }
      case "integer":
        console.log("integer: ", arg)
        if (typeof arg === "string") {
          const value = BigInt(arg)
          this.flattened.push(new Fr(value))
        } else {
          this.flattened.push(new Fr(arg))
        }
        break
      default:
        throw new Error(`Unsupported type: ${abiType.kind}`)
    }
  }

  /**
   * Encodes all the arguments for the given function ABI.
   * @returns The encoded arguments.
   */
  public encode() {
    console.log("encode: ", this.abi, this.args)
    for (let i = 0; i < this.abi.parameters.length; i += 1) {
      console.log("i: ", i)
      const parameterAbi = this.abi.parameters[i]
      console.log("parameterAbi: ", parameterAbi)
      this.encodeArgument(parameterAbi.type, this.args[i], parameterAbi.name)
    }
    return this.flattened
  }

  /**
   * Encodes an array as a BoundedVec struct.
   * @dev BoundedVec is handled as a special case rather than a generic struct for two reasons:
   * 1. It is a commonly used type
   * 2. Manual encoding it is cumbersome
   * Therefore, the input is simplified to accept a plain array of type T.
   * @param abiType - The ABI type definition.
   * @param arg - An array of items to encode.
   * @param name - The name of the parameter.
   *
   * The BoundedVec struct is defined in Noir as:
   *
   * ```noir
   * pub struct BoundedVec<T, let MaxLen: u32> {
   *   storage: [T; MaxLen],
   *   len: u32,
   * }
   * ```
   *
   * The encoding follows Noir's serialization format:
   * 1. The storage array is encoded first
   * 2. The length field is encoded second
   */
  #encodeBoundedVec(abiType: AbiType, arg: any, name?: string) {
    // First we encode the storage array
    {
      // Get the storage array type from the BoundedVec struct
      const storageField = (abiType as unknown as any).fields.find(
        (f: any) => f.name === "storage",
      )!
      const maxLength = storageField.type.length

      if (arg.length > maxLength) {
        // Create a preview of the array for the error message, limiting to first few elements
        const preview = arg
          .slice(0, 3)
          .map((x: any) => {
            if (typeof x === "object" && x !== null) {
              if (Array.isArray(x)) {
                return `[${x.join(", ")}]`
              }
              // Convert object to string representation of its key-value pairs
              return `{${Object.entries(x)
                .map(([k, v]) => `${k}: ${v}`)
                .join(", ")}}`
            }
            return `${x}`
          })
          .join(", ")
        const suffix = arg.length > 3 ? ", ..." : ""
        throw new Error(
          `Error encoding param '${name ?? "unnamed"}': ` +
            `expected an array of maximum length ${maxLength} and got ${arg.length} instead: [ ${preview}${suffix} ]`,
        )
      }

      const storageArrayItemType = storageField.type.type

      // Now we encode each item in the input array
      for (let i = 0; i < arg.length; i++) {
        this.encodeArgument(storageArrayItemType, arg[i], `storage[${i}]`)
      }

      // Then we pad the storage array with zeros such that the BoundedVec max length is correct.
      const numItemsToPad = maxLength - arg.length
      if (numItemsToPad > 0) {
        const numFieldsToPad = numItemsToPad * ArgumentEncoder.typeSize(storageArrayItemType)
        const paddingFields = new Array(numFieldsToPad).fill(Fr.ZERO)
        this.flattened.push(...paddingFields)
      }
    }

    // At last we encode the length field
    {
      const lenField = (abiType as unknown as any).fields.find((f: any) => f.name === "len")!
      this.encodeArgument(lenField.type, arg.length, "len")
    }
  }
}

/**
 * Encodes all the arguments for a function call.
 * @param abi - The function ABI entry.
 * @param args - The arguments to encode.
 * @returns The encoded arguments.
 */
export function encodeArguments(abi: FunctionAbi, args: any[]) {
  console.log("encodeArguments: ", abi, args)
  return new ArgumentEncoder(abi, args).encode()
}

/**
 * Returns the size of the arguments for a function ABI.
 * @param abi - The function ABI entry.
 * @returns The size of the arguments.
 */
export function countArgumentsSize(abi: FunctionAbi) {
  return abi.parameters.reduce(
    (acc, parameter) => acc + ArgumentEncoder.typeSize(parameter.type),
    0,
  )
}
