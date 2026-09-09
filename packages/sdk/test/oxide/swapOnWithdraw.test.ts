/**
 * The plan is what the burn and the broadcast both commit to: the escrow address must be the
 * CREATE2 image of the exact args the deploy calldata carries, or the withdrawal funds an address
 * the factory can never deploy to. These tests pin that internal consistency plus the argument
 * order of the broadcast call.
 */
import { describe, expect, it, vi } from "vitest"
import { decodeFunctionData, multicall3Abi, zeroAddress } from "viem"
import {
  predictSwapEscrowAddressLocally,
  SwapEscrowAbi,
  SwapEscrowFactoryAbi,
  SwapRoute,
} from "@oxide/l1-contracts"
import type { SIPABroadcasterContract } from "@obsidion/contracts"
import { MULTICALL3_ADDRESS } from "../../src/services/sipaClaim.js"
import {
  buildSwapEscrowExecuteCall,
  buildSwapEscrowRecoverCall,
  planSwapOnWithdraw,
  sandboxSwapOnWithdrawQuote,
  swapBroadcastCall,
  swapRouteForOutput,
} from "../../src/oxide/swapOnWithdraw.js"

const FACTORY = "0x00000000000000000000000000000000000fac70"
const DAI = "0x6b175474e89094c44da98b954eedeac495271d0f"
const RECIPIENT = "0x0000000000000000000000000000000000000b0b"
const RECOVERY = "0x0000000000000000000000000000000000005afe"
const NONCE = `0x${"11".repeat(32)}` as const
const OTHER_NONCE = `0x${"22".repeat(32)}` as const

const plan = (overrides: Partial<Parameters<typeof planSwapOnWithdraw>[0]> = {}) =>
  planSwapOnWithdraw({
    swapEscrowFactory: FACTORY,
    output: "USDT",
    l1Recipient: RECIPIENT,
    recoveryAddress: RECOVERY,
    amount: 100n * 10n ** 18n,
    processorTip: 10n ** 17n,
    proverTip: 0n,
    fpcFundingCut: 0n,
    relayerTip: 0n,
    nonce: NONCE,
    ...overrides,
  })

describe("planSwapOnWithdraw", () => {
  it("maps outputs onto Oxide's SwapRoute enum", () => {
    expect(swapRouteForOutput("USDC")).toBe(SwapRoute.USDC)
    expect(swapRouteForOutput("USDT")).toBe(SwapRoute.USDT)
    expect(swapRouteForOutput("ETH")).toBe(SwapRoute.ETH)
  })

  it("commits the escrow address to the exact args the deploy calldata carries", () => {
    const result = plan({ nonce: NONCE, relayerTip: 5n * 10n ** 18n })
    const decoded = decodeFunctionData({
      abi: SwapEscrowFactoryAbi,
      data: result.deployCalldata,
    }) as { functionName: string; args: readonly [Record<string, unknown>] }
    expect(decoded.functionName).toBe("deployAndExecute")
    expect(decoded.args[0]).toMatchObject({
      route: SwapRoute.USDT,
      recipient: expect.stringMatching(new RegExp(RECIPIENT, "i")),
      recoveryAddress: expect.stringMatching(new RegExp(RECOVERY, "i")),
      relayerTip: 5n * 10n ** 18n,
      nonce: NONCE,
    })
    expect(result.escrow).toBe(predictSwapEscrowAddressLocally(FACTORY, result.escrowArgs))
  })

  it("commits the recovery address: a different signer is a different escrow", () => {
    const a = plan()
    const b = plan({ recoveryAddress: "0x000000000000000000000000000000000000beef" })
    expect(a.escrow).not.toBe(b.escrow)
  })

  it("takes the caller's nonce, so repeat withdrawals never share an escrow", () => {
    const a = plan({ nonce: NONCE })
    const b = plan({ nonce: OTHER_NONCE })
    expect(a.escrow).not.toBe(b.escrow)
  })

  it("refuses the zero recovery address — nothing could ever sign a recovery", () => {
    expect(() => plan({ recoveryAddress: zeroAddress })).toThrow(/recoveryAddress/)
  })

  it("rejects deductions that leave nothing to swap", () => {
    // input = 100 - 0.1 - cut - tip; the factory executes only above zero, so the boundary is <= 0.
    expect(() => plan({ relayerTip: 100n * 10n ** 18n - 10n ** 17n })).toThrow(/nothing left/)
    expect(() => plan({ relayerTip: 100n * 10n ** 18n - 10n ** 17n - 1n })).not.toThrow()
  })

  it("counts the portal's FPC funding cut against the swap input", () => {
    // The portal skims the cut to FPC_FUNDER before releasing, so the escrow never sees it: the
    // same tip that clears with a zero cut must fail once the cut consumes the remainder.
    const tip = 100n * 10n ** 18n - 10n ** 17n - 1n
    expect(() => plan({ relayerTip: tip })).not.toThrow()
    expect(() => plan({ relayerTip: tip, fpcFundingCut: 1n })).toThrow(/nothing left/)
  })
})

describe("sandboxSwapOnWithdrawQuote", () => {
  const IMPL = "0x0000000000000000000000000000000000001111"
  const ROUTER = "0x0000000000000000000000000000000000002222"
  const POOL = "0x0000000000000000000000000000000000003333"
  const TOKENS = {
    USDC: "0x000000000000000000000000000000000000c0c0",
    USDT: "0x000000000000000000000000000000000000c0c1",
    WETH: `0x${"ee".repeat(20)}`,
  } as const

  const client = (rates: Partial<Record<string, bigint>>) =>
    ({
      readContract: vi.fn(
        async ({
          address,
          functionName,
          args,
        }: {
          address: string
          functionName: string
          args?: unknown[]
        }) => {
          switch (functionName) {
            case "IMPLEMENTATION":
              return IMPL
            case "UNISWAP_UNIVERSAL_ROUTER":
              return ROUTER
            case "THREE_POOL":
              return POOL
            case "USDC":
            case "USDT":
            case "WETH":
              return TOKENS[functionName]
            case "rate":
              return rates[`${address}:${String(args?.[0])}`] ?? 0n
            default:
              throw new Error(`unexpected read: ${functionName} ${JSON.stringify(args)}`)
          }
        },
      ),
    } as never)

  it("prices a stable route with the mock 3pool's payout rule: amountIn * rate / 1e18", async () => {
    const c = client({ [`${POOL}:${TOKENS.USDC}`]: 99n * 10n ** 16n })
    const quote = await sandboxSwapOnWithdrawQuote(c, FACTORY, "USDC", 2n * 10n ** 18n)
    expect(quote).toEqual({ amountOut: 198n * 10n ** 16n, decimals: 18 })
  })

  it("chains the ETH route: 3pool DAI -> USDC, then the router's USDC -> WETH rate", async () => {
    const c = client({
      [`${POOL}:${TOKENS.USDC}`]: 99n * 10n ** 16n,
      [`${ROUTER}:${TOKENS.WETH}`]: 10n ** 18n / 3000n,
    })
    const quote = await sandboxSwapOnWithdrawQuote(c, FACTORY, "ETH", 3000n * 10n ** 18n)
    expect(quote).toEqual({
      amountOut: (2970n * 10n ** 18n * (10n ** 18n / 3000n)) / 10n ** 18n,
      decimals: 18,
    })
  })

  it("rejects a zero input like the mainnet reader", async () => {
    await expect(sandboxSwapOnWithdrawQuote(client({}), FACTORY, "USDT", 0n)).rejects.toThrow(
      /greater than zero/,
    )
  })
})

describe("swap escrow self-execution and recovery calls", () => {
  const SIG = `0x${"ab".repeat(65)}` as const
  const TARGET = "0x000000000000000000000000000000000000d00d"
  const DEADLINE = 1_800_000_000n

  it("execute is the same factory.deployAndExecute the broadcast carries", () => {
    const result = plan()
    const call = buildSwapEscrowExecuteCall(FACTORY, result.escrowArgs)
    expect(call).toEqual({ to: FACTORY, data: result.deployCalldata })
  })

  it("recovers a deployed escrow with a direct recoverERC20", () => {
    const result = plan()
    const call = buildSwapEscrowRecoverCall({
      deployed: true,
      factory: FACTORY,
      escrow: result.escrow,
      args: result.escrowArgs,
      signature: SIG,
      target: TARGET,
      token: DAI,
      nonce: OTHER_NONCE,
      deadline: DEADLINE,
    })
    expect(call.to).toBe(result.escrow)
    const decoded = decodeFunctionData({ abi: SwapEscrowAbi, data: call.data })
    expect(decoded.functionName).toBe("recoverERC20")
    expect(
      (decoded.args as readonly (string | bigint)[]).map((a) =>
        typeof a === "string" ? a.toLowerCase() : a,
      ),
    ).toEqual([SIG, TARGET, DAI, OTHER_NONCE, DEADLINE])
  })

  it("deploys an escrow without code first, atomically, through Multicall3", () => {
    const result = plan()
    const call = buildSwapEscrowRecoverCall({
      deployed: false,
      factory: FACTORY,
      escrow: result.escrow,
      args: result.escrowArgs,
      signature: SIG,
      target: TARGET,
      token: DAI,
      nonce: OTHER_NONCE,
      deadline: DEADLINE,
    })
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
    expect(recoverLeg!.target.toLowerCase()).toBe(result.escrow.toLowerCase())
    expect(recoverLeg!.allowFailure).toBe(false)
    expect(
      decodeFunctionData({ abi: SwapEscrowAbi, data: recoverLeg!.callData }).functionName,
    ).toBe("recoverERC20")
  })
})

describe("swapBroadcastCall", () => {
  it("dispatches the smallest tier with (factory, dai, bytesLen, fields)", () => {
    const broadcast16k = vi.fn(() => "interaction")
    const broadcaster = {
      methods: { broadcast_l1_operation_16k: broadcast16k },
    } as unknown as SIPABroadcasterContract
    const result = plan({ nonce: NONCE })

    const interaction = swapBroadcastCall(broadcaster, result, {
      swapEscrowFactory: FACTORY,
      dai: DAI,
    })

    expect(interaction).toBe("interaction")
    expect(broadcast16k).toHaveBeenCalledTimes(1)
    const [target, payoutToken, bytesLen, fields] = broadcast16k.mock.calls[0]! as unknown[]
    expect(String(target)).toBe(FACTORY)
    expect(String(payoutToken)).toBe(DAI)
    // The deploy call is selector + (uint8, address, address, uint256, bytes32) head/tuple encoding.
    expect(bytesLen).toBe((result.deployCalldata.length - 2) / 2)
    expect(Array.isArray(fields)).toBe(true)
  })
})
