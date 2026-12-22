import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { decodeFunctionData, multicall3Abi, type Address } from "viem"
import {
  SwapEscrowAbi,
  SwapEscrowFactoryAbi,
  SwapRoute,
} from "@obsidion/l1-contracts/swap_on_withdraw.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import { MULTICALL3_ADDRESS } from "../../../src/services/sipa/sipaClaim.js"
import {
  buildEscrowRecoverCall,
  encodeSwapEscrowDeployOnly,
  encodeSwapEscrowExecute,
  predictSwapEscrow,
  swapRouteForOutput,
  type LegacySwapEscrowArgs,
  type SwapEscrowArgs,
  type SwapEscrowCommitment,
  type SwapRecovery,
} from "../../../src/oxide/escrow/swapOnWithdraw.js"

const FACTORY = "0x00000000000000000000000000000000000fac70"
const DAI = "0x6b175474e89094c44da98b954eedeac495271d0f"
const RECIPIENT = "0x0000000000000000000000000000000000000b0b"
const RECOVERY: SwapRecovery = {
  account: "0x0000000000000000000000000000000000005afe",
  salt: new Fr(7n),
}
const NONCE = `0x${"11".repeat(32)}` as const
const OTHER_NONCE = `0x${"22".repeat(32)}` as const

const ARGS: SwapEscrowArgs = {
  route: SwapRoute.USDT,
  recipient: RECIPIENT,
  daiForGas: 0n,
  minEthForGas: 0n,
  recoveryCommitment: deriveRecoveryCommitment(
    RECOVERY.salt,
    EthAddress.fromString(RECOVERY.account),
  ).toString(),
  relayerTip: 5n * 10n ** 18n,
  nonce: NONCE,
}
const V2: SwapEscrowCommitment = { layout: "v2", args: ARGS }
const ESCROW = predictSwapEscrow(FACTORY, V2)

it("maps outputs onto Oxide's SwapRoute enum", () => {
  expect(swapRouteForOutput("USDC")).toBe(SwapRoute.USDC)
  expect(swapRouteForOutput("USDT")).toBe(SwapRoute.USDT)
  expect(swapRouteForOutput("ETH")).toBe(SwapRoute.ETH)
  expect(swapRouteForOutput("DAI")).toBe(SwapRoute.DAI)
})

describe("swap escrow self-execution and recovery calls", () => {
  const SIG = `0x${"ab".repeat(65)}` as const
  const TARGET = "0x000000000000000000000000000000000000d00d"
  const DEADLINE = 1_800_000_000n

  const recoverCall = (deployed: boolean) =>
    buildEscrowRecoverCall({
      deployed,
      escrow: ESCROW,
      deploy: { to: FACTORY, data: encodeSwapEscrowDeployOnly(V2) },
      recovery: RECOVERY,
      signature: SIG,
      target: TARGET,
      token: DAI,
      nonce: OTHER_NONCE,
      deadline: DEADLINE,
    })

  /** `recoverERC20`'s args, addresses lowercased. */
  const recoverArgs = (data: `0x${string}`) => {
    const decoded = decodeFunctionData({ abi: SwapEscrowAbi, data })
    expect(decoded.functionName).toBe("recoverERC20")
    return (decoded.args as readonly (string | bigint)[]).map((a) =>
      typeof a === "string" ? a.toLowerCase() : a,
    )
  }

  it("runs the escrow with a deployAndExecute of the args its address commits to", () => {
    const decoded = decodeFunctionData({
      abi: SwapEscrowFactoryAbi,
      data: encodeSwapEscrowExecute(V2),
    }) as { functionName: string; args: readonly [Record<string, unknown>] }
    expect(decoded.functionName).toBe("deployAndExecute")
    expect(decoded.args[0]).toMatchObject({
      ...ARGS,
      recipient: expect.stringMatching(new RegExp(RECIPIENT, "i")),
    })
  })

  it("recovers a deployed escrow with a direct recoverERC20 opening the commitment", () => {
    const call = recoverCall(true)
    expect(call.to).toBe(ESCROW)
    const [salt, account, ...rest] = recoverArgs(call.data)
    expect(salt).toBe(RECOVERY.salt.toString())
    expect(account).toBe(RECOVERY.account)
    expect(rest).toEqual([SIG, TARGET, DAI, OTHER_NONCE, DEADLINE])
    expect(
      deriveRecoveryCommitment(
        Fr.fromHexString(salt as string),
        EthAddress.fromString(account as Address),
      ).toString(),
    ).toBe(ARGS.recoveryCommitment)
  })

  it("deploys an escrow without code first, atomically, through Multicall3", () => {
    const call = recoverCall(false)
    expect(call.to).toBe(MULTICALL3_ADDRESS)
    const decoded = decodeFunctionData({ abi: multicall3Abi, data: call.data }) as {
      functionName: string
      args: readonly [readonly { target: string; allowFailure: boolean; callData: `0x${string}` }[]]
    }
    expect(decoded.functionName).toBe("aggregate3")
    const [deployLeg, recoverLeg] = decoded.args[0]
    expect(deployLeg!.target.toLowerCase()).toBe(FACTORY)
    expect(deployLeg!.allowFailure).toBe(false)
    const deploy = decodeFunctionData({ abi: SwapEscrowFactoryAbi, data: deployLeg!.callData })
    expect(deploy.functionName).toBe("deploy")
    expect(recoverLeg!.target.toLowerCase()).toBe(ESCROW.toLowerCase())
    expect(recoverLeg!.allowFailure).toBe(false)
    expect(recoverLeg!.callData).toBe(recoverCall(true).data)
  })
})

describe("legacy swap escrows", () => {
  // The prod manifest's `swapEscrowFactory`: its `predictEscrowAddress` returns LEGACY_ESCROW for
  // LEGACY_ARGS.
  const LEGACY_FACTORY = "0x03b21bba8e75a1bd0354c5ecbec078cf59c85343"
  const LEGACY_ARGS: LegacySwapEscrowArgs = {
    route: SwapRoute.USDC,
    recipient: "0x1111111111111111111111111111111111111111",
    recoveryCommitment: `0x${"22".repeat(32)}`,
    relayerTip: 1234567890123456789n,
    nonce: `0x${"33".repeat(32)}`,
  }
  const LEGACY_ESCROW = "0x989bF68BCd5EBF60655AD10e45d7d182f5Afe6b0"
  const ENCODED = `${"0".repeat(64)}${"0".repeat(24)}${"11".repeat(20)}${"22".repeat(
    32,
  )}${"112210f47de98115".padStart(64, "0")}${"33".repeat(32)}`
  const legacy: SwapEscrowCommitment = { layout: "legacy", args: LEGACY_ARGS }

  it("derives the escrow the legacy factory deploys", () => {
    expect(predictSwapEscrow(LEGACY_FACTORY, legacy)).toBe(LEGACY_ESCROW)
    expect(
      predictSwapEscrow(LEGACY_FACTORY, {
        layout: "v2",
        args: { ...LEGACY_ARGS, daiForGas: 0n, minEthForGas: 0n },
      }),
    ).not.toBe(LEGACY_ESCROW)
  })

  it("runs the swap with the legacy deployAndExecute", () => {
    expect(encodeSwapEscrowExecute(legacy)).toBe(`0xd1cb17ef${ENCODED}`)
  })

  it("deploys an escrow without code with the legacy deploy", () => {
    expect(encodeSwapEscrowDeployOnly(legacy)).toBe(`0xebd3470d${ENCODED}`)
  })
})
