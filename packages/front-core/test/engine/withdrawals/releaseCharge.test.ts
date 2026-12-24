// @vitest-environment node
/**
 * What a burn's release request holds of the allowance that pays its batch, what a view expects it
 * to hold before the burn is built, and the refusal of a burn whose request the allowance cannot
 * pay. A request takes the gas limit its release was measured at, and the cap where it has none.
 */
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { DaiPayout } from "@obsidion/l1-contracts/relay_gas.js"
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"
import {
  buildExecutorBridgeOut,
  buildExecutorPayout,
  buildExecutorSwap,
  buildSwappedExecutorPayout,
  priceRelay,
  type ClaimFpcAllowance,
  type ExecutorRail,
  type WithdrawalOptions,
  type readClaimFpcAllowance,
} from "@obsidion/sdk"
import { getAddress } from "viem"
import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { fasterBurnCharge } from "../../../src/engine/withdrawals/fasterWithdrawal"
import {
  assertReleaseCovered,
  measuredRelease,
  releaseAllowance,
  releaseCharge,
} from "../../../src/engine/withdrawals/releaseCharge"
import {
  EXECUTOR,
  JAR,
  L2_TOKEN,
  PORTAL,
  QUOTE,
  WALLET,
  WITHDRAWER,
  domainOf,
  releaseRail,
} from "./releaseFixtures"

const AZTEC = 10n ** 18n
const MAINNET_DAI = getAddress("0x6B175474E89094C44Da98b954EedeAC495271d0F")
/** A token whose plain payout was never measured on mainnet. */
const OTHER_TOKEN = getAddress(`0x${"c0".repeat(20)}`)

const sponsor = await releaseRail()
const tuple = {
  portal: PORTAL,
  token: MAINNET_DAI,
  l2Token: L2_TOKEN.toString(),
  feeJar: JAR,
  oxideWithdrawer: WITHDRAWER,
}
const rail: ExecutorRail = {
  deployment: {
    executor: { id: "fea-multistep-v6", address: EXECUTOR, adapters: {} },
    portal: PORTAL,
    token: MAINNET_DAI,
    feeJar: JAR,
  },
  fee: 2n * 10n ** 17n,
}
const burn = {
  from: AztecAddress.fromBigIntUnsafe(20n),
  recipient: EthAddress.fromString(`0x${"b0".repeat(20)}`),
  amount: 1_000n * 10n ** 18n,
}
const release = { quote: QUOTE, domain: domainOf(PORTAL) }
const direct: WithdrawalOptions = { tuple, executorPayout: rail, release }
/** The same burn as a route's, measured as `measured`. */
const routed = (measured: "ETH_FROM_DAI" | undefined): WithdrawalOptions => ({
  tuple,
  multiStep: {
    operation: buildExecutorPayout(rail, { ...burn, proverTip: 0n }),
    executor: rail.deployment.executor,
    measured,
  },
  release,
})
/** What a unit of gas costs a request with no latency tip, in AZTEC base units. */
const perGas = priceRelay(QUOTE.inputs, {
  waitsForProof: true,
  withLatencyTip: false,
}).maxAztecPerGas

describe("measuredRelease", () => {
  it.each([
    ["a route's own measurement", routed("ETH_FROM_DAI"), tuple, "ETH_FROM_DAI"],
    ["nothing for a route measured as nothing", routed(undefined), tuple, undefined],
    ["a plain payout of mainnet DAI", direct, tuple, "DAI"],
    [
      "nothing for a plain payout of another mainnet token",
      direct,
      { token: OTHER_TOKEN },
      undefined,
    ],
    [
      "a plain payout off mainnet, which pays out as DAI does",
      { ...direct, release: { ...release, domain: { ...release.domain, l1ChainId: 31_337n } } },
      { token: OTHER_TOKEN },
      "DAI",
    ],
  ] as const)("names %s", (_, options, of, measured) => {
    expect(measuredRelease(of, options)).toBe(measured)
  })
})

describe("releaseCharge", () => {
  it("sizes the request by the gas limit its release was measured at, and by the cap without one", () => {
    const measured = releaseCharge(WALLET, sponsor, tuple, burn, direct)
    const capped = releaseCharge(WALLET, sponsor, { ...tuple, token: OTHER_TOKEN }, burn, direct)
    expect(measured).toBeGreaterThan(0n)
    expect(capped - measured).toBe(
      (RELAY_GAS_LIMITS.WITHDRAWAL_CAP - RELAY_GAS_LIMITS.WITHDRAWAL_DAI) * perGas,
    )
  })

  it("sizes a route's request by the route's measurement", () => {
    const swap = releaseCharge(WALLET, sponsor, tuple, burn, routed("ETH_FROM_DAI"))
    const capped = releaseCharge(WALLET, sponsor, tuple, burn, routed(undefined))
    expect(capped - swap).toBe(
      (RELAY_GAS_LIMITS.WITHDRAWAL_CAP - RELAY_GAS_LIMITS.WITHDRAWAL_ETH_FROM_DAI) * perGas,
    )
  })

  it("holds a faster burn's latency tip too, up to the rail's cap", () => {
    const latency = { tip: sponsor.maxLatencyTip, deadline: QUOTE.chainNow + 2_640n }
    const standard = releaseCharge(WALLET, sponsor, tuple, burn, direct)
    const faster = releaseCharge(WALLET, sponsor, tuple, burn, {
      ...direct,
      release: { ...release, latency },
    })
    expect(faster - standard).toBeGreaterThanOrEqual(latency.tip)
  })

  it("refuses a latency tip above the rail's cap as fees too high", () => {
    const latency = { tip: sponsor.maxLatencyTip + 1n, deadline: QUOTE.chainNow + 2_640n }
    expect(() =>
      releaseCharge(WALLET, sponsor, tuple, burn, { ...direct, release: { ...release, latency } }),
    ).toThrow(expect.objectContaining({ code: "sponsorship.feesTooHigh" }))
  })

  it("refuses a request the rail does not take at the L1 fees read, as fees too high", async () => {
    const tight = await releaseRail({ maxAztecPerGas: 1n })
    expect(() => releaseCharge(WALLET, tight, tuple, burn, direct)).toThrow(
      expect.objectContaining({ code: "sponsorship.feesTooHigh" }),
    )
  })

  it.each([
    ["release contract", { oxideWithdrawer: undefined }],
    ["fee jar", { feeJar: undefined }],
  ])("refuses a deployment that names no %s", (_, missing) => {
    expect(() => releaseCharge(WALLET, sponsor, { ...tuple, ...missing }, burn, direct)).toThrow(
      expect.objectContaining({ code: "config.invalid" }),
    )
  })
})

describe("fasterBurnCharge", () => {
  const account = getAddress(`0x${"7e".repeat(20)}`)
  const adapter = (n: number) => getAddress(`0x${n.toString(16).padStart(40, "0")}`)
  const executor = {
    ...rail.deployment.executor,
    recoveryEscrowFactory: getAddress(`0x${"fa".repeat(20)}`),
    adapters: {
      makerPsm: adapter(1),
      curve: adapter(2),
      uniswapV3: adapter(3),
      weth: adapter(4),
      across: adapter(5),
    },
  }
  const swapping = { deployment: { ...rail.deployment, executor }, fee: rail.fee }
  const latency = { tip: 100n * AZTEC, deadline: QUOTE.chainNow + 2_640n }
  const args = {
    from: burn.from,
    recipient: getAddress(`0x${"b0".repeat(20)}`),
    amount: burn.amount,
    proverTip: 10n ** 17n,
    recovery: { salt: new Fr(7n), account },
    nonce: `0x${"9a".repeat(32)}` as const,
  }
  const swapped = (output: "DAI" | "USDC" | "USDT", withGas: boolean) =>
    buildSwappedExecutorPayout(swapping, {
      ...args,
      output,
      minOut: 990n * 10n ** 6n,
      ...(withGas && { gas: { dai: 10n * 10n ** 18n, minOut: 1n } }),
    })
  const bridged = (token: "USDC" | "USDT") =>
    buildExecutorBridgeOut(swapping.deployment, {
      ...args,
      token,
      chainId: 42_161,
      acrossFee: 120_000n,
      conversionMinOut: 990n * 10n ** 6n,
      fee: rail.fee,
    })
  const swap = () => buildExecutorSwap(swapping.deployment, { ...args, fee: rail.fee, minOut: 1n })

  it.each<[string, DaiPayout, (() => Pick<ReturnType<typeof swap>, "operation" | "measured">)?]>([
    ["DAI", { coin: "DAI" }],
    ["USDC", { coin: "USDC" }, () => swapped("USDC", false)],
    ["USDT", { coin: "USDT" }, () => swapped("USDT", false)],
    ["DAI with gas", { coin: "DAI", withGas: true }, () => swapped("DAI", true)],
    ["USDC with gas", { coin: "USDC", withGas: true }, () => swapped("USDC", true)],
    ["USDT with gas", { coin: "USDT", withGas: true }, () => swapped("USDT", true)],
    ["ETH", { coin: "ETH" }, swap],
    ["USDC on another chain", { coin: "USDC", bridged: true }, () => bridged("USDC")],
    ["USDT on another chain", { coin: "USDT", bridged: true }, () => bridged("USDT")],
  ])("covers what a faster burn to %s is charged, and its batch's L2 fee", (_, payout, build) => {
    const route = build?.()
    const charge = releaseCharge(WALLET, sponsor, tuple, burn, {
      tuple,
      ...(route ? { multiStep: { ...route, executor } } : { executorPayout: rail }),
      release: { ...release, latency },
    })
    const expected = fasterBurnCharge({ relay: QUOTE, latencyTip: latency.tip }, payout)
    expect(expected).toBeGreaterThanOrEqual(charge + 4n * AZTEC)
    expect(expected).toBeLessThanOrEqual((charge * 21n) / 20n + 5n * AZTEC)
  })
})

describe("the allowance that pays a release", () => {
  const ACCOUNT = AztecAddress.fromBigIntUnsafe(20n)
  const PAYER = AztecAddress.fromBigIntUnsafe(21n)
  const wallet = { ...WALLET, advance: async () => {} } as typeof WALLET
  const deps = { wallet, account: { getAddress: () => ACCOUNT } }
  const held = (spendable: bigint, over: Partial<ClaimFpcAllowance> = {}): ClaimFpcAllowance => ({
    subscribed: true,
    spendable,
    allowance: sponsor.allowance,
    refillPeriod: 86_400,
    ...over,
  })
  /** An account with `own` left, beside a payer with `payer` left, on the sponsor's rail alone. */
  const reads =
    (own: ClaimFpcAllowance, payer = held(0n)): typeof readClaimFpcAllowance =>
    async (_wallet, fpcAddress, _artifact, user, railId) => {
      if (!fpcAddress.equals(sponsor.fpcAddress) || railId !== sponsor.railId)
        throw new Error("read off the sponsor's rail")
      return user.equals(PAYER) ? payer : own
    }

  it("reads the acting account's, and the payer's where the rail names one", async () => {
    const read = reads(held(7n * AZTEC), held(9n * AZTEC))
    expect(await releaseAllowance(deps, sponsor, read)).toMatchObject({ available: 7n * AZTEC })
    expect(await releaseAllowance(deps, { ...sponsor, payer: PAYER }, read)).toMatchObject({
      available: 9n * AZTEC,
    })
  })

  it("lets a release through that what is left covers", async () => {
    await expect(
      assertReleaseCovered(deps, sponsor, 7n * AZTEC, reads(held(7n * AZTEC))),
    ).resolves.toBeUndefined()
  })

  it("counts the whole allowance of an account that has not subscribed yet", async () => {
    const fresh = held(0n, { subscribed: false })
    await expect(
      assertReleaseCovered(deps, sponsor, sponsor.allowance, reads(fresh)),
    ).resolves.toBeUndefined()
  })

  it("reads again at a fresh anchor before it refuses, since the allowance may have refilled", async () => {
    let left = held(0n)
    const advance = vi.fn(async () => void (left = held(sponsor.allowance)))
    const refilled = { ...deps, wallet: { ...WALLET, advance } as unknown as typeof WALLET }
    await expect(
      assertReleaseCovered(refilled, sponsor, 7n * AZTEC, async () => left),
    ).resolves.toBeUndefined()
    expect(advance).toHaveBeenCalledTimes(1)
  })

  it("refuses a release above what is left as an exhausted allowance", async () => {
    await expect(
      assertReleaseCovered(deps, sponsor, 7n * AZTEC + 1n, reads(held(7n * AZTEC))),
    ).rejects.toMatchObject({ code: "sponsorship.allowanceExhausted" })
  })

  it("refuses a release above the rail's whole allowance as fees too high", async () => {
    await expect(
      assertReleaseCovered(deps, sponsor, sponsor.allowance + 1n, reads(held(sponsor.allowance))),
    ).rejects.toMatchObject({ code: "sponsorship.feesTooHigh" })
  })
})
