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
import {
  MOVE_RECOVERY_CHUNKS,
  assertMoveFits,
  buildMove,
  compileMove,
} from "../../../src/oxide/holdings/moveRoute.js"
import type { MoveArgs } from "../../../src/oxide/holdings/moveRoute.js"
import {
  DAI,
  ERC4626_ADAPTER,
  EXECUTOR,
  FEE_JAR,
  MULTI_STEP,
  PORTAL_DEPOSIT_ADAPTER,
  SKY_CONVERTER_ADAPTER,
  USDC,
  USDS,
  VAULT,
  fakeChain,
  vaultHolding,
} from "./holdingFixtures.js"

const COMMITMENT = `0x${"01".repeat(32)}` as Hex
const route = () => readHoldingRoute(fakeChain(), HOLDING_ADAPTERS, vaultHolding("DaiUsds"))

const move = (over: Partial<MoveArgs> = {}): MoveArgs => ({
  direction: "in",
  minOut: 7n,
  conversionMinOut: 9n,
  recipientCommitment: COMMITMENT,
  from: AztecAddress.fromNumberUnsafe(2),
  amount: 1_000n,
  proverTip: 1n,
  fee: 2n,
  recovery: { salt: new Fr(3n), account: `0x${"0a".repeat(20)}` as Address },
  recoveryMemo: Buffer.from([1, 2, 3]),
  ...over,
})

const calls = (direction: "in" | "out") =>
  route().then((r) => compileMove(r, move({ direction })).calls)

describe("compileMove", () => {
  it("converts, then deposits into the vault, then into the vault's portal, moving in", async () => {
    expect(await calls("in")).toEqual([
      { target: SKY_CONVERTER_ADAPTER, call: "daiToUsds" },
      { target: ERC4626_ADAPTER, call: "erc4626Deposit" },
      { target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" },
    ])
  })

  it("redeems, then converts back, then deposits into the base's portal, moving out", async () => {
    expect(await calls("out")).toEqual([
      { target: ERC4626_ADAPTER, call: "erc4626Redeem" },
      { target: SKY_CONVERTER_ADAPTER, call: "usdsToDai" },
      { target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" },
    ])
  })
})

describe("buildMove", () => {
  it("burns to the executor a route that runs on its adapters, carrying the memo", async () => {
    const built = buildMove(await route(), move())
    expect(built.operation.executor.toString()).toBe(EXECUTOR.toLowerCase())
    expect(built.operation.recoveryMemo).toEqual(Buffer.from([1, 2, 3]))
    expect(() =>
      assertRouteOnExecutor({ executor: EXECUTOR, payload: built.payload }, MULTI_STEP, FEE_JAR),
    ).not.toThrow()
    expect(built.recoveryChunks).toBeLessThanOrEqual(MOVE_RECOVERY_CHUNKS)
  })

  it.each([
    { direction: "in", jar: "base" },
    { direction: "out", jar: "held" },
  ] as const)(
    "moving $direction, tips no relayer and pays the fee to the $jar bridge's jar",
    async ({ direction, jar }) => {
      const holding = await route()
      const jars = { base: `0x${"b1".repeat(20)}`, held: `0x${"b2".repeat(20)}` } as const
      const deployment = {
        ...holding.deployment,
        base: { ...holding.deployment.base, feeJar: jars.base },
        held: { ...holding.deployment.held, feeJar: jars.held },
      }
      const { payload } = buildMove({ ...holding, deployment }, move({ direction }))
      expect(payload.relayerTip).toBe(0n)
      expect(payload.transfers).toEqual([{ amount: 2n, recipient: getAddress(jars[jar]) }])
    },
  )

  it("refuses a move on a deployment without a fee jar", async () => {
    const holding = await route()
    const { feeJar: _, ...base } = holding.deployment.base
    const jarless = { ...holding, deployment: { ...holding.deployment, base } }
    expect(() => buildMove(jarless, move())).toThrow(
      expect.objectContaining({ code: "config.invalid" }),
    )
    expect(() => assertMoveFits(jarless, "in", Buffer.alloc(0))).toThrow(
      expect.objectContaining({ code: "config.invalid" }),
    )
  })

  it("refuses a move whose recovery data outgrows a sponsored withdrawal", async () => {
    const holding = await route()
    const memo = Buffer.alloc(2_000)
    expect(() => buildMove(holding, move({ recoveryMemo: memo }))).toThrow(
      expect.objectContaining({ code: "move.routeTooLong" }),
    )
    expect(() => assertMoveFits(holding, "out", memo)).toThrow(
      expect.objectContaining({ code: "move.routeTooLong" }),
    )
    expect(() => assertMoveFits(holding, "out", Buffer.alloc(0))).not.toThrow()
  })
})

describe("a move's measured release", () => {
  const PSM = getAddress(PSM_MAINNET.litePsm)
  const MAINNET = getAddress(MAINNET_DAI.toString())

  /** A vault `share` of `asset` on a DAI base `dai`, reached through `conversion`. */
  const built = async (
    conversion: ConversionKind,
    tokens: { dai: Address; share: Address; asset: Address },
    direction: "in" | "out",
    chainId = 1,
  ) => {
    const fixture = vaultHolding(conversion)
    const holding: Holding = {
      ...fixture,
      base: { ...fixture.base, underlying: tokens.dai, token: tokens.dai },
      held: { ...fixture.held, underlying: tokens.share, token: tokens.share },
    }
    const client = {
      ...fakeChain(),
      getChainId: async () => chainId,
      readContract: async (read: { address: Address; functionName: string }) => {
        const answers: Record<string, unknown> = {
          [`${getAddress(tokens.share)}.asset`]: tokens.asset,
          [`${SKY_CONVERTER_ADAPTER}.DAI`]: tokens.dai,
          [`${SKY_CONVERTER_ADAPTER}.USDS`]: tokens.asset,
          [`${PSM}.dai`]: tokens.dai,
          [`${PSM}.gem`]: tokens.asset,
          [`${PSM}.to18ConversionFactor`]: 10n ** 12n,
        }
        const answer = answers[`${read.address}.${read.functionName}`]
        if (answer === undefined) throw new Error(`unexpected ${read.functionName}`)
        return answer
      },
    }
    const route = await readHoldingRoute(client as never, HOLDING_ADAPTERS, holding)
    return buildMove(route, move({ direction }))
  }

  const SKY = {
    conversion: "DaiUsds",
    tokens: { dai: MAINNET, share: MAINNET_SUSDS, asset: USDS },
  } as const
  const STEAK = {
    conversion: "Psm",
    tokens: { dai: MAINNET, share: MAINNET_STEAKUSDC, asset: USDC },
  } as const

  it.each([
    {
      vault: "the sUSDS vault through Sky's converter",
      ...SKY,
      direction: "in",
      release: "SAVINGS_ENTRY",
    },
    {
      vault: "the sUSDS vault through Sky's converter",
      ...SKY,
      direction: "out",
      release: "SAVINGS_EXIT",
    },
    { vault: "steakUSDC through the PSM", ...STEAK, direction: "in", release: "STEAKUSDC_ENTRY" },
    { vault: "steakUSDC through the PSM", ...STEAK, direction: "out", release: "STEAKUSDC_EXIT" },
  ] as const)(
    "names $release for mainnet DAI and $vault, moving $direction",
    async ({ conversion, tokens, direction, release }) => {
      expect((await built(conversion, tokens, direction)).measured).toBe(release)
    },
  )

  it.each([
    {
      name: "the same route between other tokens",
      conversion: "DaiUsds",
      tokens: { dai: DAI, share: VAULT, asset: USDS },
    },
    {
      name: "mainnet DAI and another vault through Sky's converter",
      conversion: "DaiUsds",
      tokens: { dai: MAINNET, share: VAULT, asset: USDS },
    },
    {
      name: "another DAI and steakUSDC through the PSM",
      conversion: "Psm",
      tokens: { dai: DAI, share: MAINNET_STEAKUSDC, asset: USDC },
    },
    {
      name: "mainnet DAI and steakUSDC with Sky's converter in the PSM's place",
      conversion: "DaiUsds",
      tokens: { dai: MAINNET, share: MAINNET_STEAKUSDC, asset: USDS },
    },
    {
      name: "mainnet DAI and sUSDS with the PSM in Sky's converter's place",
      conversion: "Psm",
      tokens: { dai: MAINNET, share: MAINNET_SUSDS, asset: USDC },
    },
    {
      name: "mainnet DAI and sUSDS on a route with no conversion",
      conversion: "None",
      tokens: { dai: MAINNET, share: MAINNET_SUSDS, asset: MAINNET },
    },
  ] as const)("names none for $name, either way", async ({ conversion, tokens }) => {
    expect((await built(conversion, tokens, "in")).measured).toBeUndefined()
    expect((await built(conversion, tokens, "out")).measured).toBeUndefined()
  })

  it.each([
    {
      name: "a stand-in of Sky's vault",
      conversion: "DaiUsds",
      tokens: { dai: DAI, share: VAULT, asset: USDS },
      releases: ["SAVINGS_ENTRY", "SAVINGS_EXIT"],
    },
    {
      name: "a stand-in with no conversion",
      conversion: "None",
      tokens: { dai: DAI, share: VAULT, asset: DAI },
      releases: ["SAVINGS_ENTRY", "SAVINGS_EXIT"],
    },
    {
      name: "a mainnet fork's steakUSDC",
      ...STEAK,
      releases: ["STEAKUSDC_ENTRY", "STEAKUSDC_EXIT"],
    },
  ] as const)(
    "names $releases for $name on another chain",
    async ({ conversion, tokens, releases }) => {
      const [entry, exit] = releases
      expect((await built(conversion, tokens, "in", 31337)).measured).toBe(entry)
      expect((await built(conversion, tokens, "out", 31337)).measured).toBe(exit)
    },
  )
})
