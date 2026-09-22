import { describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { DepositSubsidyManagerAbi } from "@oxide/l1-contracts"
import {
  decodeL1OperationCalldata,
  L1OperationConditionKind,
} from "@oxide/oxide-lib/l1_operation_calldata.js"
import { MAINNET_DAI, MAINNET_USDC, MAINNET_USDT } from "@oxide/l1-contracts/deposit_tokens.js"
import { decodeFunctionData, multicall3Abi, toFunctionSelector, type Address, type Hex } from "viem"
import { buildSipaSweepBroadcasts } from "../../src/services/sipaIntents.js"

const address = (byte: string) => `0x${byte.repeat(20)}` as Address
const params = {
  recipient: AztecAddress.ZERO,
  sharedSecretSalt: Fr.ONE,
  resweepable: true,
  intentHash: `0x${"11".repeat(32)}` as Hex,
  sipa: address("22"),
  sipaFactory: address("33"),
  deployArgs: {
    implementation: address("44"),
    intentHash: `0x${"11".repeat(32)}` as Hex,
    recoveryCommitment: `0x${"00".repeat(32)}` as Hex,
    rollupVersion: 7n,
    resweepable: true,
  },
  intentData: `0x${"55".repeat(32)}` as Hex,
  proofs: "0x" as Hex,
  operationExecutor: address("66"),
  depositSubsidyManager: address("77"),
  chainId: 1n,
}

describe("SIPA sweep broadcasts", () => {
  it("binds each accepted funding token to its balance condition and sweep, paying in the pool's payout token", () => {
    const broadcast = vi.fn(() => ({}))
    const tokens = [MAINNET_DAI, MAINNET_USDC, MAINNET_USDT].map(
      (token) => token.toString() as Address,
    )
    buildSipaSweepBroadcasts({ methods: { broadcast_sipa: broadcast } } as never, {
      ...params,
      tokens: [...tokens, tokens[0]!],
    })
    expect(broadcast).toHaveBeenCalledTimes(3)
    for (const [index, call] of broadcast.mock.calls.entries()) {
      const args = call as unknown as any[]
      expect(args[6].toString()).toBe(MAINNET_DAI.toString())
      expect(args[9].kind).toBe(L1OperationConditionKind.Balance)
      expect(args[9].token.toString()).toBe(tokens[index])
      expect(args[9].recipient.toString()).toBe(params.sipa)
      const data = `0x${decodeL1OperationCalldata(args[7], args[8]).toString("hex")}` as Hex
      const batch = decodeFunctionData({ abi: multicall3Abi, data })
      expect(batch.functionName).toBe("aggregate3")
      const calls = batch.args![0] as { target: Address; callData: Hex }[]
      expect(calls[0]!.target.toLowerCase()).toBe(params.sipaFactory)
      expect(calls[1]!.target.toLowerCase()).toBe(params.depositSubsidyManager)
      const sweep = decodeFunctionData({ abi: DepositSubsidyManagerAbi, data: calls[1]!.callData })
      expect(sweep.functionName).toBe("sweepForSubsidy")
      expect(
        sweep.args?.map((value) => (typeof value === "string" ? value.toLowerCase() : value)),
      ).toEqual([
        params.sipa,
        tokens[index],
        params.operationExecutor,
        params.intentData,
        params.proofs,
      ])
    }
  })

  it("does not build a broadcast without a funding token", () => {
    const broadcast = vi.fn()
    expect(() =>
      buildSipaSweepBroadcasts({ methods: { broadcast_sipa: broadcast } } as never, {
        ...params,
        tokens: [],
      }),
    ).toThrow("funding token")
    expect(broadcast).not.toHaveBeenCalled()
  })
})

it("retains the legacy factory selector and nine-argument broadcaster for old sources", () => {
  const broadcast = vi.fn((..._args: unknown[]) => ({}))
  const { recoveryCommitment: _commitment, ...common } = params.deployArgs
  buildSipaSweepBroadcasts({ methods: { broadcast_sipa: broadcast } } as never, {
    ...params,
    tokens: [params.sipa],
    broadcasterProtocol: "legacy",
    deployArgs: { ...common, recoveryAddress: address("88") },
  })
  const args = broadcast.mock.calls[0] as any[]
  expect(args).toHaveLength(9)
  const data = `0x${decodeL1OperationCalldata(args[7], args[8]).toString("hex")}` as Hex
  const batch = decodeFunctionData({ abi: multicall3Abi, data })
  const calls = batch.args![0] as { target: Address; callData: Hex }[]
  expect(calls[0]!.callData.slice(0, 10)).toBe(
    toFunctionSelector("deploySIPA(address,bytes32,address,uint256,bool)"),
  )
})
