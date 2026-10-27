// @vitest-environment node
import { describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { pinnedOxideDeployment } from "@obsidion/core/oxide"
import {
  PortalDepositAdapterAbi,
  UniswapV3AdapterAbi,
  decodeMultiStepPayload,
  uniswapV3Path,
} from "@oxide/l1-contracts/multi_step_executor.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import { decodeFunctionData, getAddress, type Address, type Hex } from "viem"
import { deriveSwapSalts } from "../../../src/oxide/oxideAccountKeys"
import {
  DEFAULT_SWAP_POOL_FEE,
  resolveBridgeSwaps,
  type BridgeSwaps,
} from "../../../src/core/services/swaps/swapDeployment"
import { SwapFeeError, quoteSwap, swapFees } from "../../../src/core/services/swaps/swapQuote"
import { buildSwap, settleSwap, type SwapMove } from "../../../src/core/services/swaps/swapMoves"

const DAI = "0x00000000000000000000000000000000000000d1" as Address
const WETH = "0x00000000000000000000000000000000000000e1" as Address
const DAI_PORTAL = "0x00000000000000000000000000000000000000aa" as Address
const WETH_PORTAL = "0x00000000000000000000000000000000000000bb" as Address
const DAI_EXECUTOR = "0x00000000000000000000000000000000000000c1" as Address
const WETH_EXECUTOR = "0x00000000000000000000000000000000000000c2" as Address
const UNISWAP = "0x00000000000000000000000000000000000000f1" as Address
const PORTAL_DEPOSIT = "0x00000000000000000000000000000000000000f2" as Address
const QUOTER = "0x00000000000000000000000000000000000000f3" as Address
const FEE_RECIPIENT = "0x00000000000000000000000000000000000000f4" as Address
const RECOVERY = "0x00000000000000000000000000000000000000f5" as Address
const l1 = (byte: string) => `0x${byte.repeat(20)}`
const l2 = (byte: string) => `0x${byte.repeat(32)}`
const masterSecret = new Fr(7n)
const recipient = AztecAddress.fromStringUnsafe(`0x${"0".repeat(63)}5`)

const bridge = (key: string, token: string, portal: string, byte: string) => ({
  key,
  bridgeId: `brg-${key}-sandbox`,
  token,
  underlying: token,
  portal,
  l2Token: l2(byte),
  plainWithdrawalExecutor: l1(`e${byte[1]}`),
})

function deployment(contracts: Record<string, string>, variables?: Record<string, unknown>) {
  return pinnedOxideDeployment(
    {
      schemaVersion: "5",
      deployments: [
        {
          label: "sandbox",
          deployedAt: "2026-10-20T00:00:00.000Z",
          updatedAt: "2026-10-20T00:00:00.000Z",
          chainId: "31337",
          rollupVersion: "1",
          enclaveUrl: "http://localhost:5071/rpc",
          feeToken: DAI,
          features: {
            "fea-swap-sandbox": {
              project: "swap",
              bridges: { dai: "brg-dai-sandbox", weth: "brg-weth-sandbox" },
              contracts,
              ...(variables ? { variables } : {}),
            },
          },
          bridges: [bridge("dai", DAI, DAI_PORTAL, "a1"), bridge("weth", WETH, WETH_PORTAL, "a2")],
        },
      ],
    },
    { portal: DAI_PORTAL },
  ).deployment
}

const CONTRACTS = {
  "uniswapV3Adapter": UNISWAP,
  "portalDepositAdapter": PORTAL_DEPOSIT,
  "uniswapV3Quoter": QUOTER,
  "multiStepExecutor.dai": DAI_EXECUTOR,
  "multiStepExecutor.weth": WETH_EXECUTOR,
}

const swaps = (): BridgeSwaps => resolveBridgeSwaps(deployment(CONTRACTS))!

describe("resolveBridgeSwaps", () => {
  it("lists every bridge the swap feature binds with its executor, the adapters and the quoter", () => {
    const resolved = swaps()

    expect(resolved.assets.map((a) => [a.role, a.token, a.portal, a.executor])).toEqual([
      ["dai", DAI, DAI_PORTAL, DAI_EXECUTOR],
      ["weth", WETH, WETH_PORTAL, WETH_EXECUTOR],
    ])
    expect(resolved.adapters).toEqual({ uniswapV3: UNISWAP, portalDeposit: PORTAL_DEPOSIT })
    expect(resolved.quoter).toBe(QUOTER)
    expect(resolved.poolFee).toBe(DEFAULT_SWAP_POOL_FEE)
  })

  it("reads the pool fee the feature names", () => {
    expect(resolveBridgeSwaps(deployment(CONTRACTS, { poolFee: 3000 }))!.poolFee).toBe(3000)
  })

  it("offers no swaps where a bridge lacks its executor, or the quoter is missing", () => {
    const { "multiStepExecutor.weth": _, ...noWethExecutor } = CONTRACTS
    const { uniswapV3Quoter: __, ...noQuoter } = CONTRACTS
    expect(resolveBridgeSwaps(deployment(noWethExecutor))).toBeUndefined()
    expect(resolveBridgeSwaps(deployment(noQuoter))).toBeUndefined()
  })
})

function quoteDeps(
  opts: { tip?: bigint; out?: bigint; walletFee?: { bps: bigint; recipient?: Address } } = {},
) {
  const simulateContract = vi.fn(async () => ({
    result: [opts.out ?? 3n * 10n ** 17n, [], [], 0n],
  }))
  return {
    simulateContract,
    deps: {
      client: { simulateContract } as never,
      swaps: swaps(),
      executorFee: async (executor: Address) => (executor === DAI_EXECUTOR ? 10n ** 17n : 0n),
      relayerTip: async () => opts.tip ?? 2n * 10n ** 18n,
      ...(opts.walletFee ? { walletFee: opts.walletFee } : {}),
    },
  }
}

describe("quoteSwap", () => {
  it("swaps what the fees leave and allows the default slippage below the quoted output", async () => {
    const { deps, simulateContract } = quoteDeps()

    const quote = await quoteSwap(deps, "dai", "weth", 1_000n * 10n ** 18n)

    expect(quote.withdrawalFee).toBe(10n ** 17n)
    expect(quote.relayerTip).toBe(2n * 10n ** 18n)
    expect(quote.walletFee).toBe(0n)
    expect(quote.amountIn).toBe(1_000n * 10n ** 18n - 10n ** 17n - 2n * 10n ** 18n)
    expect(quote.expectedOut).toBe(3n * 10n ** 17n)
    expect(quote.minOut).toBe((3n * 10n ** 17n * 9_950n) / 10_000n)
    expect(simulateContract).toHaveBeenCalledWith(
      expect.objectContaining({
        address: QUOTER,
        functionName: "quoteExactInput",
        args: [uniswapV3Path([DAI, WETH], [DEFAULT_SWAP_POOL_FEE]), quote.amountIn],
      }),
    )
  })

  it("takes the wallet fee from the amount only where it names a recipient", async () => {
    const withRecipient = await quoteSwap(
      quoteDeps({ walletFee: { bps: 25n, recipient: FEE_RECIPIENT } }).deps,
      "dai",
      "weth",
      1_000n * 10n ** 18n,
    )
    const withoutRecipient = await quoteSwap(
      quoteDeps({ walletFee: { bps: 25n } }).deps,
      "dai",
      "weth",
      1_000n * 10n ** 18n,
    )

    expect(withRecipient.walletFee).toBe(25n * 10n ** 17n)
    expect(withRecipient.walletFeeRecipient).toBe(FEE_RECIPIENT)
    expect(swapFees(withRecipient)).toBe(10n ** 17n + 2n * 10n ** 18n + 25n * 10n ** 17n)
    expect(withoutRecipient.walletFee).toBe(0n)
  })

  it("refuses an amount the fees eat, and a swap into the same balance", async () => {
    await expect(
      quoteSwap(quoteDeps().deps, "dai", "weth", 2n * 10n ** 18n),
    ).rejects.toBeInstanceOf(SwapFeeError)
    await expect(quoteSwap(quoteDeps().deps, "dai", "dai", 10n ** 18n)).rejects.toThrow(
      /two different/,
    )
  })
})

describe("buildSwap", () => {
  it("burns into the source executor, swaps to the destination token and deposits for the account's commitment", async () => {
    const quote = await quoteSwap(
      quoteDeps({ walletFee: { bps: 25n, recipient: FEE_RECIPIENT } }).deps,
      "dai",
      "weth",
      1_000n * 10n ** 18n,
    )

    const built = await buildSwap(
      { swaps: swaps(), masterSecret, recipient, recoveryAccount: RECOVERY },
      quote,
    )

    expect(built.multiStep.executor).toBe(DAI_EXECUTOR)
    expect(built.multiStep.withdrawalFee).toBe(quote.withdrawalFee)
    expect(built.destinationPortal).toBe(WETH_PORTAL)
    const commitment = await computeRecipientCommitment(
      deriveSwapSalts(masterSecret, built.nonce).recipient,
      recipient,
    )
    expect(built.recipientCommitment).toBe(commitment.toString())
    const payload = decodeMultiStepPayload(built.multiStep.userPayload)
    expect(payload.relayerTip).toBe(quote.relayerTip)
    expect(payload.transfers).toEqual([
      { amount: quote.walletFee, recipient: getAddress(FEE_RECIPIENT) },
    ])
    const [swap, deposit] = payload.steps
    expect(decodeFunctionData({ abi: UniswapV3AdapterAbi, data: swap!.data }).args?.[2]).toBe(
      quote.minOut,
    )
    expect(decodeFunctionData({ abi: PortalDepositAdapterAbi, data: deposit!.data }).args).toEqual([
      getAddress(WETH_PORTAL),
      2n ** 256n - 1n,
      built.recipientCommitment,
    ])
  })
})

describe("settleSwap", () => {
  const move = (extra: Partial<SwapMove> = {}): SwapMove => ({
    withdrawalLocalId: "w1",
    from: "dai",
    to: "weth",
    nonce: `0x${"01".repeat(32)}` as Hex,
    recipientCommitment: `0x${"02".repeat(32)}` as Hex,
    destinationPortal: WETH_PORTAL,
    amount: "10",
    expectedOut: "3",
    minOut: "2",
    startTime: 0,
    depositScanFloor: "5",
    ...extra,
  })

  function settleDeps(opts: { deposit?: boolean; claimFails?: boolean } = {}) {
    const claim = vi.fn(async () => {
      if (opts.claimFails) throw new Error("No L1 to L2 message found")
      return undefined as never
    })
    const getContractEvents = vi.fn(async () =>
      opts.deposit === false ? [] : [{ args: { index: 12n, amount: 34n } }],
    )
    const destination = vi.fn(async () => ({
      fromBlock: 3n,
      claimer: { claimSweptDeposit: claim },
    }))
    return {
      claim,
      destination,
      getContractEvents,
      deps: {
        publicClient: {
          getContractEvents,
          getBlockNumber: async () => 100n,
          getBlock: async () => ({ number: 36n }),
        } as never,
        masterSecret,
        recipient,
        destination,
      },
    }
  }

  it("finds the deposit in the destination portal by its commitment and claims it with the swap's salt", async () => {
    const { deps, claim, destination, getContractEvents } = settleDeps()

    const { move: settled, stored } = await settleSwap(move(), deps)

    expect(destination).toHaveBeenCalledWith(WETH_PORTAL)
    expect(getContractEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        address: WETH_PORTAL,
        args: { recipientCommitment: move().recipientCommitment },
      }),
    )
    expect(claim).toHaveBeenCalledWith({
      inboxIndex: 12n,
      amount: 34n,
      recipient,
      sharedSecretSalt: deriveSwapSalts(masterSecret, move().nonce).recipient,
    })
    expect(stored).toBe(true)
    expect(settled.deposit).toMatchObject({ inboxIndex: "12", amount: "34", claimed: true })
  })

  it("keeps a found deposit unclaimed when the claim fails, and moves the cursor when none is found", async () => {
    const failing = await settleSwap(move(), settleDeps({ claimFails: true }).deps)
    expect(failing.claimError).toBeInstanceOf(Error)
    expect(failing.move.deposit?.claimed).toBe(false)

    const none = await settleSwap(move(), settleDeps({ deposit: false }).deps)
    expect(none.move.deposit).toBeUndefined()
    expect(none.move.depositScanFrom).toBe("37")
  })

  it("leaves a claimed swap alone", async () => {
    const { deps, destination } = settleDeps()
    const claimed = move({ deposit: { inboxIndex: "1", amount: "1", claimed: true } })

    expect((await settleSwap(claimed, deps)).move).toBe(claimed)
    expect(destination).not.toHaveBeenCalled()
  })
})
