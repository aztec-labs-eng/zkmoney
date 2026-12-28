/**
 * The approval screen names a dapp's call only from the contract's own artifact, and always keeps
 * the exact fields the call carries.
 */
import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { type ContractArtifact, FunctionSelector } from "@aztec-labs/stdlib/abi"
import type { ObsidionWallet } from "../../../src/obsidion/ObsidionWallet.js"
import { describeCall } from "../../../src/services/dapp/dappTx.js"

const CONTRACT = AztecAddress.fromStringUnsafe(`0x${"0c".repeat(32)}`)
const POOL = AztecAddress.fromStringUnsafe(`0x${"0d".repeat(32)}`)

const ADDRESS = {
  kind: "struct",
  path: "aztec::protocol_types::address::aztec_address::AztecAddress",
  fields: [{ name: "inner", type: { kind: "field" } }],
} as const

/** A contract with one function whose arguments nest a struct, an address and an array. */
const ARTIFACT = {
  name: "Router",
  functions: [
    {
      name: "route",
      functionType: "private",
      isInitializer: false,
      isStatic: false,
      isOnlySelf: false,
      parameters: [
        {
          name: "amount",
          type: { kind: "integer", sign: "unsigned", width: 64 },
          visibility: "private",
        },
        {
          name: "path",
          type: {
            kind: "struct",
            path: "router::Path",
            fields: [
              { name: "pool", type: ADDRESS },
              {
                name: "hops",
                type: {
                  kind: "array",
                  length: 2,
                  type: { kind: "integer", sign: "unsigned", width: 8 },
                },
              },
            ],
          },
          visibility: "private",
        },
      ],
      returnTypes: [],
      errorTypes: {},
    },
  ],
  nonDispatchPublicFunctions: [],
  outputs: { structs: {}, globals: {} },
  storageLayout: {},
  fileMap: {},
} as unknown as ContractArtifact

/** A wallet whose node knows the contract's class when `artifact` is given. */
function walletWith(artifact?: ContractArtifact, nodeFails = false): ObsidionWallet {
  const classId = Fr.random()
  return {
    node: {
      getContract: () =>
        nodeFails
          ? Promise.reject(new Error("node down"))
          : Promise.resolve(artifact ? { currentContractClassId: classId } : undefined),
    },
    pxe: { getContractArtifact: () => Promise.resolve(artifact) },
  } as unknown as ObsidionWallet
}

const ROUTE = () =>
  FunctionSelector.fromNameAndParameters("route", ARTIFACT.functions[0]!.parameters)
const ARGS = [new Fr(500n), POOL.toField(), new Fr(3n), new Fr(7n)]

describe("describeCall", () => {
  it("decodes nested arguments by the artifact, and keeps the exact fields", async () => {
    const d = await describeCall(walletWith(ARTIFACT), CONTRACT, await ROUTE(), ARGS)
    expect(d).toMatchObject({
      contract: CONTRACT.toString(),
      contractName: "Router",
      functionName: "route",
    })
    expect(d.args.map((a) => a.name)).toEqual(["amount", "path"])
    expect(d.args[0]!.value).toBe("500")
    expect(d.args[1]!.value).toContain(POOL.toString())
    expect(d.args[1]!.value).toContain("[3, 7]")
    expect(d.fields).toEqual(ARGS.map((a) => a.toString()))
  })

  it("shows the raw fields when the field count does not match the function", async () => {
    const short = ARGS.slice(0, 3)
    const d = await describeCall(walletWith(ARTIFACT), CONTRACT, await ROUTE(), short)
    expect(d.functionName).toBe("route")
    expect(d.args.map((a) => a.value)).toEqual(short.map((a) => a.toString()))
    expect(d.fields).toEqual(short.map((a) => a.toString()))
  })

  it("names no function for a selector the artifact lacks", async () => {
    const other = await FunctionSelector.fromSignature("drain(Field)")
    const d = await describeCall(walletWith(ARTIFACT), CONTRACT, other, ARGS)
    expect(d.contractName).toBe("Router")
    expect(d.functionName).toBeUndefined()
    expect(d.args.map((a) => a.value)).toEqual(ARGS.map((a) => a.toString()))
  })

  it("names nothing for an unknown contract or an unreachable node, and keeps the fields", async () => {
    for (const wallet of [walletWith(undefined), walletWith(ARTIFACT, true)]) {
      const d = await describeCall(wallet, CONTRACT, await ROUTE(), ARGS)
      expect(d.contractName).toBeUndefined()
      expect(d.functionName).toBeUndefined()
      expect(d.args.map((a) => a.value)).toEqual(ARGS.map((a) => a.toString()))
      expect(d.fields).toEqual(ARGS.map((a) => a.toString()))
    }
  })
})
