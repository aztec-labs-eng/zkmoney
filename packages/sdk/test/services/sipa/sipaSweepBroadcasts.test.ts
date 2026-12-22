import { describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { SIPAAbi } from "@obsidion/l1-contracts/artifacts.js"
import { encodeIntentDeploySIPA } from "@obsidion/l1-contracts/intent_sipa.js"
import { MULTICALL3_ADDRESS } from "@obsidion/l1-contracts/sipa_sweep_operation.js"
import {
  decodeL1OperationCalldata,
  L1_OPERATION_BROADCAST_TIERS,
  L1OperationConditionKind,
  type L1OperationCondition,
} from "@obsidion/l1-contracts/l1_operation_calldata.js"
import { MAINNET_DAI, MAINNET_USDC, MAINNET_USDT } from "@obsidion/l1-contracts/deposit_tokens.js"
import {
  decodeFunctionData,
  keccak256,
  multicall3Abi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import {
  assertFactoryDeploysSipa,
  buildSipaSweepBroadcasts,
} from "../../../src/services/sipa/sipaIntents.js"

const address = (byte: string) => `0x${byte.repeat(20)}` as Address
const params = {
  recipient: AztecAddress.fromBigIntUnsafe(0xbee0n),
  sharedSecretSalt: new Fr(9n),
  resweepable: true,
  intentHash: `0x${"11".repeat(16)}${"99".repeat(16)}` as Hex,
  sipa: address("22"),
  sipaFactory: address("33"),
  deployArgs: {
    implementation: address("44"),
    intentHash: `0x${"11".repeat(16)}${"99".repeat(16)}` as Hex,
    recoveryCommitment: `0x${"00".repeat(32)}` as Hex,
    rollupVersion: 7n,
    resweepable: true,
    forwardingTable: address("99"),
  },
  intentData: `0x${"55".repeat(32)}` as Hex,
  proofs: "0x" as Hex,
  operationExecutor: address("66"),
  chainId: 1n,
  deployed: false,
}

const STABLECOINS = [MAINNET_DAI, MAINNET_USDC, MAINNET_USDT].map(
  (token) => token.toString() as Address,
)

/**
 * Token and Broadcaster stubs that record every call and return a tagged interaction. `broadcasts` holds one entry per
 * operation, a pair call's two operations each under the pair's method.
 */
type BroadcastArgs = [
  target: { toString(): string },
  payoutToken: { toString(): string },
  bytesLen: number,
  fields: Fr[],
  condition: L1OperationCondition,
]

function stubs() {
  const notify = vi.fn((...args: unknown[]) => ({ call: "notify", args }))
  const broadcasts: { method: string; args: BroadcastArgs }[] = []
  const methods = Object.fromEntries(
    [
      ...L1_OPERATION_BROADCAST_TIERS.map(({ method }) => method),
      "broadcast_l1_operation_pair_2k",
    ].map((method) => [
      method,
      (...args: unknown[]) => {
        if (method === "broadcast_l1_operation_pair_2k") {
          for (const i of [0, 1])
            broadcasts.push({
              method,
              args: args.map((arg) => (arg as unknown[])[i]) as BroadcastArgs,
            })
        } else broadcasts.push({ method, args: args as BroadcastArgs })
        return { call: method, args }
      },
    ]),
  )
  return {
    token: { methods: { notify_sipa_recipient: notify } } as never,
    broadcaster: { methods } as never,
    notify,
    broadcasts,
  }
}

const calldata = (bytesLen: number, fields: Fr[]) =>
  `0x${decodeL1OperationCalldata(bytesLen, fields).toString("hex")}` as Hex
const callNames = (calls: unknown[]) => calls.map((call) => (call as { call: string }).call)

/** The token, the relayer and the reveals of a `sweep` call. */
const sweepArgs = (data: Hex) => {
  const { functionName, args } = decodeFunctionData({ abi: SIPAAbi, data })
  expect(functionName).toBe("sweep")
  return args?.map((value) => (typeof value === "string" ? value.toLowerCase() : value))
}
const sweepOf = (token: Address) => [
  token.toLowerCase(),
  params.operationExecutor,
  params.intentData,
  params.proofs,
]

describe("SIPA sweep broadcasts", () => {
  it("notifies the recipient, then binds each token to its balance condition and deploy-and-sweep", () => {
    const { token, broadcaster, notify, broadcasts } = stubs()

    const calls = buildSipaSweepBroadcasts(token, broadcaster, { ...params, tokens: STABLECOINS })

    // One tx: the SIPA event first, then one operation per token, two per pair call.
    expect(callNames(calls)).toEqual([
      "notify",
      "broadcast_l1_operation_pair_2k",
      "broadcast_l1_operation_2k",
    ])
    expect(notify).toHaveBeenCalledWith(
      params.recipient,
      params.sharedSecretSalt,
      params.resweepable,
      BigInt(`0x${"11".repeat(16)}`),
      BigInt(`0x${"99".repeat(16)}`),
    )

    expect(broadcasts).toHaveLength(3)
    for (const [index, { args }] of broadcasts.entries()) {
      const [target, payoutToken, bytesLen, fields, condition] = args
      expect(target.toString().toLowerCase()).toBe(MULTICALL3_ADDRESS.toLowerCase())
      // Mainnet stablecoins are swept into DAI, so every sweep pays out in DAI.
      expect(payoutToken.toString()).toBe(MAINNET_DAI.toString())
      expect(condition.kind).toBe(L1OperationConditionKind.Balance)
      expect(condition.token.toString()).toBe(STABLECOINS[index])
      expect(condition.recipient.toString()).toBe(params.sipa)

      const { args: batch } = decodeFunctionData({
        abi: multicall3Abi,
        data: calldata(bytesLen, fields),
      })
      const [deploy, sweep] = batch[0] as readonly { target: Address; callData: Hex }[]
      expect(deploy!.target.toLowerCase()).toBe(params.sipaFactory)
      expect(deploy!.callData).toBe(encodeIntentDeploySIPA(params.deployArgs))
      expect(sweep!.target.toLowerCase()).toBe(params.sipa)
      expect(sweepArgs(sweep!.callData)).toEqual(sweepOf(STABLECOINS[index]!))
    }
  })

  it("sweeps a SIPA that has code without the factory call", () => {
    const { token, broadcaster, broadcasts } = stubs()

    buildSipaSweepBroadcasts(token, broadcaster, {
      ...params,
      deployed: true,
      tokens: STABLECOINS,
    })

    expect(broadcasts).toHaveLength(3)
    for (const [index, { args }] of broadcasts.entries()) {
      const [target, , bytesLen, fields] = args
      expect(target.toString().toLowerCase()).toBe(params.sipa)
      expect(sweepArgs(calldata(bytesLen, fields))).toEqual(sweepOf(STABLECOINS[index]!))
    }
  })

  it("fits four tokens in one sponsored tx: one event and two pair calls", () => {
    const { token, broadcaster } = stubs()
    const calls = buildSipaSweepBroadcasts(token, broadcaster, {
      ...params,
      chainId: 31337n,
      tokens: [address("81"), address("82"), address("83"), address("84")],
    })
    expect(callNames(calls)).toEqual([
      "notify",
      "broadcast_l1_operation_pair_2k",
      "broadcast_l1_operation_pair_2k",
    ])
  })

  it("does not build a broadcast without a token", () => {
    const { token, broadcaster } = stubs()
    expect(() => buildSipaSweepBroadcasts(token, broadcaster, { ...params, tokens: [] })).toThrow(
      "at least one token",
    )
  })
})

describe("assertFactoryDeploysSipa", () => {
  const { intentData } = params
  const target = {
    sipaFactory: params.sipaFactory,
    deployArgs: { ...params.deployArgs, intentHash: keccak256(intentData) },
    intentData,
    sipa: params.sipa,
  }
  const { rollupVersion: _, forwardingTable: __, ...typedArgs } = target.deployArgs

  /** An L1 whose factory predicts `predicted`. */
  const l1 = (predicted: Address) => {
    const readContract = vi.fn(async () => predicted)
    return { client: { readContract } as unknown as PublicClient, readContract }
  }

  it.each([
    ["the intent factory", target.deployArgs],
    ["a per-type factory", typedArgs],
  ])("accepts the address %s predicts, and refuses another", async (_, deployArgs) => {
    const { client, readContract } = l1(target.sipa)
    const checked = { ...target, deployArgs }
    await expect(assertFactoryDeploysSipa(client, checked)).resolves.toBeUndefined()
    expect(readContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: target.sipaFactory, functionName: "predictSIPA" }),
    )

    const other = address("ee")
    await expect(assertFactoryDeploysSipa(l1(other).client, checked)).rejects.toThrow(
      `would deploy ${other}`,
    )
  })

  it("refuses intent data that does not hash to the committed intent hash", async () => {
    await expect(
      assertFactoryDeploysSipa(l1(target.sipa).client, { ...target, intentData: "0x1234" }),
    ).rejects.toThrow("hashes to")
  })
})
