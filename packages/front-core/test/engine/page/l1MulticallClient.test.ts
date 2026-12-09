// @vitest-environment node
/**
 * The registration discovery derives every fee under both salts at once; through
 * `l1MulticallClient` the deriver's reads leave as one implementation read and one predictSIPA batch.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  multicall3Abi,
  type Hex,
} from "viem"
import { foundry } from "viem/chains"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { MULTICALL3_ADDRESS } from "@obsidion/sdk"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { l1MulticallClient } from "../../../src/engine/page/pageChain"
import {
  createRegistrationSipaDeriver,
  NO_NAME_PORTAL_RECIPIENT,
  oxideEnvFromTuple,
} from "../../../src/oxide/oxideRegistrationDeps"

const TUPLE = {
  rollupVersion: "3",
  registry: "0x0000000000000000000000000000000000000001",
  ensDomain: "zk.money",
  token: "0x0000000000000000000000000000000000000004",
  portal: "0x0000000000000000000000000000000000000012",
  registrationSIPAFactory: "0x0000000000000000000000000000000000000013",
  forwardingTable: "0x0000000000000000000000000000000000000014",
} as unknown as OxideEnvTuple

type Call = { id: number; method: string; params: [{ to: string; data: Hex }] }

/** The L1 node: it answers each Multicall3 call with one address per read, recording its size. */
function multicallL1() {
  const batches: { to: string; calls: number }[] = []
  const address = encodeAbiParameters([{ type: "address" }], [`0x${"00".repeat(19)}b2`])
  const answer = ({ id, method, params }: Call) => {
    if (method !== "eth_call") throw new Error(`unexpected ${method}`)
    const { to, data } = params[0]
    const { args } = decodeFunctionData({ abi: multicall3Abi, data }) as unknown as {
      args: [readonly unknown[]]
    }
    batches.push({ to, calls: args[0].length })
    const result = encodeFunctionResult({
      abi: multicall3Abi,
      functionName: "aggregate3",
      result: args[0].map(() => ({ success: true, returnData: address })),
    })
    return { jsonrpc: "2.0", id, result }
  }
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as Call | Call[]
    return Response.json(Array.isArray(body) ? body.map(answer) : answer(body))
  })
  return batches
}

afterEach(() => vi.unstubAllGlobals())

describe("l1MulticallClient", () => {
  it("sends a discovery's fourteen address predictions as one call", async () => {
    const batches = multicallL1()
    const client = l1MulticallClient({ l1Chain: foundry, l1RpcUrl: "http://l1.test" })
    const env = oxideEnvFromTuple(TUPLE, {
      resolverOperator: "0x00000000000000000000000000000000000000e6",
      l1ChainId: foundry.id,
      accountFactory: "0x0000000000000000000000000000000000000002",
      namePortalRecipient: NO_NAME_PORTAL_RECIPIENT,
    })
    const derive = createRegistrationSipaDeriver({ publicClient: client, env, tuple: TUPLE })
    const salts = [undefined, `0x${"05".repeat(31)}` as Hex]
    await Promise.all(
      salts.flatMap((sharedSecretSalt) =>
        [0n, 1n, 2n, 3n, 4n, 5n, 6n].map((fee) =>
          derive({
            owner: "0x00000000000000000000000000000000000000c3",
            nameHash: `0x${"0d".repeat(32)}`,
            l2Address: `0x${"0e".repeat(32)}`,
            fee,
            beneficiary: "0x00000000000000000000000000000000000000f4",
            masterSecret: new Fr(7n),
            sharedSecretSalt,
          }),
        ),
      ),
    )
    expect(batches).toEqual([
      { to: MULTICALL3_ADDRESS, calls: 1 },
      { to: MULTICALL3_ADDRESS, calls: 14 },
    ])
  })
})
