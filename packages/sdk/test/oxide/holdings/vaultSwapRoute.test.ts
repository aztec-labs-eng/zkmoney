import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ConversionKind, Holding } from "@obsidion/core/oxide"
import { MAINNET_DAI } from "@obsidion/l1-contracts/deposit_tokens.js"
import { MAINNET_STEAKUSDC, MAINNET_SUSDS } from "@obsidion/l1-contracts/relay_gas.js"
import { getAddress } from "viem"
import type { Address, Hex } from "viem"
import { HOLDING_ADAPTERS } from "../../../src/oxide/holdings/adapters.js"
import { PSM_MAINNET } from "../../../src/oxide/holdings/conversions/psm.js"
import {
  assertRouteOnExecutor,
  readHoldingRoute,
} from "../../../src/oxide/holdings/holdingDeployment.js"
import { readVaultMove } from "../../../src/oxide/holdings/moveBurns.js"
import { MOVE_RECOVERY_CHUNKS } from "../../../src/oxide/holdings/moveRoute.js"
import {
  assertVaultSwapFits,
  buildVaultSwap,
  compileVaultSwap,
} from "../../../src/oxide/holdings/vaultSwapRoute.js"
import type { VaultSwapArgs } from "../../../src/oxide/holdings/vaultSwapRoute.js"
import { encodeWithdrawalMemo } from "../../../src/services/withdrawal/withdrawalMemo.js"
import {
  DAI,
  ERC4626_ADAPTER,
  EXECUTOR,
  FEE_JAR,
  MAKER_PSM_ADAPTER,
  MULTI_STEP,
  PORTAL_DEPOSIT_ADAPTER,
  SKY_CONVERTER_ADAPTER,
  UNISWAP_V3_ADAPTER,
  USDC,
  USDS,
  vaultHolding,
} from "./holdingFixtures.js"

const address = (n: number): Address => getAddress(`0x${n.toString(16).padStart(40, "0")}`)
const VAULT_A = address(0x7a0a)
const VAULT_B = address(0x7a0b)
const PORTAL_A = address(0x900a)
const PORTAL_B = address(0x900b)
const PSM = getAddress(PSM_MAINNET.litePsm)
const ASSET: Record<string, Address> = { None: DAI, DaiUsds: USDS, Psm: USDC }
const FEE = 3n * 10n ** 17n
const COMMITMENT = `0x${"01".repeat(32)}` as Hex
const NONCE = `0x${"02".repeat(32)}` as Hex
/** The memo every vault move's burn carries. */
const MEMO = encodeWithdrawalMemo({ vaultMove: { nonce: NONCE } })

/** A vault's holding on `base`, the fixtures' DAI unless given. */
const holding = (kind: ConversionKind, vault: Address, portal: Address, base = DAI): Holding => {
  const fixture = vaultHolding(kind)
  return {
    ...fixture,
    base: { ...fixture.base, underlying: base, token: base },
    held: { ...fixture.held, underlying: vault, token: vault, portal },
  }
}

interface Vaults {
  a: { kind: ConversionKind; vault: Address }
  b: { kind: ConversionKind; vault: Address }
  base: Address
  chainId?: number
}

/** A chain with both vaults, Sky's converter and the PSM. */
const chain = ({ a, b, base, chainId = 1 }: Vaults) => ({
  getChainId: async () => chainId,
  simulateBlocks: async () => {
    throw new Error("unexpected simulateBlocks")
  },
  getBlock: async () => {
    throw new Error("unexpected getBlock")
  },
  readContract: async (read: { address: Address; functionName: string }) => {
    const answers: Record<string, unknown> = {
      [`${a.vault}.asset`]: ASSET[a.kind],
      [`${b.vault}.asset`]: ASSET[b.kind],
      [`${SKY_CONVERTER_ADAPTER}.DAI`]: base,
      [`${SKY_CONVERTER_ADAPTER}.USDS`]: USDS,
      [`${PSM}.dai`]: base,
      [`${PSM}.gem`]: USDC,
      [`${PSM}.to18ConversionFactor`]: 10n ** 12n,
    }
    const answer = answers[`${read.address}.${read.functionName}`]
    if (answer === undefined) throw new Error(`unexpected ${read.functionName} on ${read.address}`)
    return answer
  },
})

const routesOf = async (vaults: Vaults) => {
  const client = chain(vaults) as never
  const { a, b, base } = vaults
  return {
    from: await readHoldingRoute(
      client,
      HOLDING_ADAPTERS,
      holding(a.kind, a.vault, PORTAL_A, base),
    ),
    to: await readHoldingRoute(client, HOLDING_ADAPTERS, holding(b.kind, b.vault, PORTAL_B, base)),
  }
}

const vaultSwapRoutes = (a: ConversionKind, b: ConversionKind) =>
  routesOf({ a: { kind: a, vault: VAULT_A }, b: { kind: b, vault: VAULT_B }, base: DAI })

const vaultSwapArgs = (over: Partial<VaultSwapArgs> = {}): VaultSwapArgs => ({
  redeemMinOut: 5n,
  baseMinOut: 6n,
  assetMinOut: 7n,
  minOut: 8n,
  recipientCommitment: COMMITMENT,
  from: AztecAddress.fromNumberUnsafe(2),
  amount: 10n ** 21n,
  proverTip: 0n,
  fee: FEE,
  recovery: { salt: new Fr(3n), account: `0x${"0a".repeat(20)}` as Address },
  recoveryMemo: MEMO,
  ...over,
})

describe("compileVaultSwap", () => {
  it("runs the source's steps out, then the destination's steps in, into its held portal", async () => {
    const { from, to } = await vaultSwapRoutes("DaiUsds", "Psm")
    expect(compileVaultSwap(from, to, vaultSwapArgs()).calls).toEqual([
      { target: ERC4626_ADAPTER, call: "erc4626Redeem" },
      { target: SKY_CONVERTER_ADAPTER, call: "usdsToDai" },
      { target: MAKER_PSM_ADAPTER, call: "psmBuyGem" },
      { target: ERC4626_ADAPTER, call: "erc4626Deposit" },
      { target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" },
    ])
    const back = await vaultSwapRoutes("Psm", "DaiUsds")
    expect(compileVaultSwap(back.from, back.to, vaultSwapArgs()).calls).toEqual([
      { target: ERC4626_ADAPTER, call: "erc4626Redeem" },
      { target: UNISWAP_V3_ADAPTER, call: "uniswapV3ExactIn" },
      { target: SKY_CONVERTER_ADAPTER, call: "daiToUsds" },
      { target: ERC4626_ADAPTER, call: "erc4626Deposit" },
      { target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" },
    ])
  })

  it("refuses a swap into the same vault, or onto another executor", async () => {
    const { from, to } = await vaultSwapRoutes("None", "None")
    expect(() => compileVaultSwap(from, from, vaultSwapArgs())).toThrow(
      expect.objectContaining({ code: "move.routeMismatch" }),
    )
    const elsewhere = { ...to, deployment: { ...to.deployment, executor: address(0xe2) } }
    expect(() => compileVaultSwap(from, elsewhere, vaultSwapArgs())).toThrow(
      expect.objectContaining({ code: "move.routeMismatch" }),
    )
  })
})

describe("buildVaultSwap", () => {
  it("burns the source's shares to the executor, on its adapters, and reads back as a move into the destination", async () => {
    const { from, to } = await vaultSwapRoutes("None", "Psm")
    const built = buildVaultSwap(from, to, vaultSwapArgs())
    expect(built.operation.executor.toString()).toBe(EXECUTOR.toLowerCase())
    expect(() =>
      assertRouteOnExecutor({ executor: EXECUTOR, payload: built.payload }, MULTI_STEP, FEE_JAR),
    ).not.toThrow()
    const read = readVaultMove(
      {
        finalizationData: {
          executor: built.operation.executor,
          amount: built.operation.amount,
          userPayload: built.operation.userPayload,
        },
        memo: built.operation.recoveryMemo,
      } as never,
      [EXECUTOR],
    )
    expect(read).toEqual({
      amount: 10n ** 21n,
      nonce: NONCE,
      destination: PORTAL_B,
      recipientCommitment: COMMITMENT,
    })
  })

  it("tips no relayer and pays the fee to the source bridge's jar, in its shares", async () => {
    const { from, to } = await vaultSwapRoutes("DaiUsds", "Psm")
    const jars = { from: `0x${"b1".repeat(20)}`, to: `0x${"b2".repeat(20)}` } as const
    const jarred = (route: typeof from, feeJar: Address) => ({
      ...route,
      deployment: { ...route.deployment, held: { ...route.deployment.held, feeJar } },
    })
    const { payload } = buildVaultSwap(
      jarred(from, jars.from),
      jarred(to, jars.to),
      vaultSwapArgs(),
    )
    expect(payload.relayerTip).toBe(0n)
    expect(payload.transfers).toEqual([{ amount: FEE, recipient: getAddress(jars.from) }])
  })

  it("refuses a swap out of a deployment without a fee jar", async () => {
    const { from, to } = await vaultSwapRoutes("None", "Psm")
    const { feeJar: _, ...held } = from.deployment.held
    const jarless = { ...from, deployment: { ...from.deployment, held } }
    expect(() => buildVaultSwap(jarless, to, vaultSwapArgs())).toThrow(
      expect.objectContaining({ code: "config.invalid" }),
    )
    expect(() => assertVaultSwapFits(jarless, to, MEMO)).toThrow(
      expect.objectContaining({ code: "config.invalid" }),
    )
  })
})

describe("a swap's measured release", () => {
  const MAINNET = getAddress(MAINNET_DAI.toString())
  const SUSDS = { kind: "DaiUsds", vault: MAINNET_SUSDS } as const
  const STEAK = { kind: "Psm", vault: MAINNET_STEAKUSDC } as const
  const measured = async (vaults: Vaults) => {
    const { from, to } = await routesOf(vaults)
    return buildVaultSwap(from, to, vaultSwapArgs()).measured
  }

  it.each([
    {
      name: "the sUSDS vault into steakUSDC",
      a: SUSDS,
      b: STEAK,
      release: "SWAP_SUSDS_TO_STEAKUSDC",
    },
    {
      name: "steakUSDC into the sUSDS vault",
      a: STEAK,
      b: SUSDS,
      release: "SWAP_STEAKUSDC_TO_SUSDS",
    },
  ] as const)("names $release for $name over mainnet DAI", async ({ a, b, release }) => {
    expect(await measured({ a, b, base: MAINNET })).toBe(release)
  })

  it.each([
    { name: "the same routes over another DAI", a: SUSDS, b: STEAK, base: DAI },
    {
      name: "the same routes between other vaults",
      a: { kind: "DaiUsds", vault: VAULT_A },
      b: { kind: "Psm", vault: VAULT_B },
      base: MAINNET,
    },
    {
      name: "the measured vaults on a route with no conversion",
      a: { kind: "Psm", vault: MAINNET_SUSDS },
      b: STEAK,
      base: MAINNET,
    },
  ] as const)("names none for $name, either way", async ({ a, b, base }) => {
    expect(await measured({ a, b, base })).toBeUndefined()
    expect(await measured({ a: b, b: a, base })).toBeUndefined()
  })

  it("names the larger release for stand-in vaults on another chain, and a mainnet fork's own", async () => {
    const chainId = 31337
    const [a, b] = [
      { kind: "DaiUsds", vault: VAULT_A },
      { kind: "None", vault: VAULT_B },
    ] as const
    expect(await measured({ a, b, base: DAI, chainId })).toBe("SWAP_STEAKUSDC_TO_SUSDS")
    expect(await measured({ a: SUSDS, b: STEAK, base: MAINNET, chainId })).toBe(
      "SWAP_SUSDS_TO_STEAKUSDC",
    )
  })

  it("names none for the measured vaults on a route with one call changed", async () => {
    const { from, to } = await routesOf({ a: SUSDS, b: STEAK, base: MAINNET })
    const sold = {
      ...to,
      conversion: {
        ...to.conversion,
        steps: (...args: Parameters<typeof to.conversion.steps>) =>
          to.conversion.steps(...args).map((step) => ({ ...step, fn: "psmSellGem" })),
      },
    }
    expect(buildVaultSwap(from, sold, vaultSwapArgs()).measured).toBeUndefined()
  })
})

describe("a swap's burn, pair by pair", () => {
  const KINDS = ["None", "DaiUsds", "Psm"] as const satisfies readonly ConversionKind[]

  it("takes at most the cap's recovery chunks with its fee transfer", async () => {
    const rows: Record<string, [calls: number, chunks: number]> = {}
    for (const a of KINDS) {
      for (const b of KINDS) {
        const { from, to } = await vaultSwapRoutes(a, b)
        const built = buildVaultSwap(from, to, vaultSwapArgs())
        expect(built.payload.transfers, `${a} -> ${b}`).toHaveLength(1)
        expect(built.recoveryChunks, `${a} -> ${b}`).toBeLessThanOrEqual(MOVE_RECOVERY_CHUNKS)
        expect(() => assertVaultSwapFits(from, to, MEMO), `${a} -> ${b}`).not.toThrow()
        rows[`${a} -> ${b}`] = [built.calls.length, built.recoveryChunks]
      }
    }
    expect(rows).toEqual({
      "None -> None": [3, 5],
      "None -> DaiUsds": [4, 6],
      "None -> Psm": [4, 6],
      "DaiUsds -> None": [4, 6],
      "DaiUsds -> DaiUsds": [3, 5],
      "DaiUsds -> Psm": [5, 6],
      "Psm -> None": [4, 6],
      "Psm -> DaiUsds": [5, 7],
      "Psm -> Psm": [3, 5],
    })
  })
})
