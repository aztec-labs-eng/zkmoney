// @vitest-environment node
import { describe, expect, it } from "vitest"
import { USD_PRICE_DECIMALS, WalletError, type Lookup } from "@obsidion/front-core/headless"
import { fmt } from "../../../src/fmt"
import { assetFigure } from "../../../src/format"
import copy from "../../../src/withdraw/investWithdraw.copy"
import {
  selectInvestBurn,
  investFigures,
  investWithdrawMax,
  investWithdrawTransition,
  selectInvestWithdrawLines,
  selectInvestWithdrawProblem,
  selectInvestWithdrawRequest,
  type InvestAddressScreening,
  type InvestWithdrawQuote,
  type InvestWithdrawState,
} from "../../../src/flows/withdraw/investWithdraw"

const E18 = 10n ** 18n
const CAP = 3n * E18
const QUOTE: InvestWithdrawQuote = {
  amount: E18,
  networkFee: 30n,
  relayerFloor: 27n,
  protocolFee: 70n,
  bridgeFee: 0n,
  receives: E18 - 100n,
  output: { token: "ETH", decimals: 18 },
}

describe("investWithdrawMax", () => {
  it.each([
    ["all the units held", E18, E18],
    ["the limit per withdrawal, of a larger balance", 5n * E18, CAP],
    ["nothing until the units are read", undefined, undefined],
  ])("takes %s", (_name, units, max) => {
    expect(investWithdrawMax(units, CAP)).toBe(max)
  })
})

describe("selectInvestBurn", () => {
  it.each<[string, Parameters<typeof selectInvestBurn>[0], ReturnType<typeof selectInvestBurn>]>([
    ["a typed From as typed", { side: "from", typed: 10n, fee: 3n }, { burn: 10n, solving: false }],
    [
      "a typed To with its fee on top",
      { side: "to", typed: 10n, fee: 3n },
      { burn: 13n, solving: false },
    ],
    [
      "a typed To alone while its fee is unknown",
      { side: "to", typed: 10n, fee: undefined },
      { burn: 10n, solving: true },
    ],
    [
      "nothing for nothing typed",
      { side: "to", typed: undefined, fee: undefined },
      { burn: undefined, solving: false },
    ],
  ])("burns %s", (_, input, out) => {
    expect(selectInvestBurn(input)).toEqual(out)
  })
})

describe("selectInvestWithdrawRequest", () => {
  const TO = "0x7777777777777777777777777777777777777777"
  const request = (
    amount: bigint | undefined,
    units: bigint | undefined,
    recipient: string | null,
  ) =>
    selectInvestWithdrawRequest({
      asset: "eth",
      amount,
      units,
      cap: CAP,
      recipient,
      chainId: 1,
      token: "ETH",
    })

  it.each([
    ["an amount within the balance and the limit", request(E18, 2n * E18, TO), E18],
    ["the whole balance", request(2n * E18, 2n * E18, TO), 2n * E18],
    ["the limit, of a larger balance", request(CAP, 5n * E18, TO), CAP],
    ["nothing typed", request(undefined, E18, TO), undefined],
    ["zero", request(0n, E18, TO), undefined],
    ["more than the balance", request(2n * E18, E18, TO), undefined],
    ["a balance not read yet", request(E18, undefined, TO), undefined],
    ["more than one withdrawal takes", request(CAP + 1n, 5n * E18, TO), undefined],
    ["an address screening has not cleared", request(E18, 2n * E18, null), undefined],
  ])("prices %s", (_name, read, amount) => {
    expect(read).toEqual(
      amount === undefined
        ? undefined
        : { asset: "eth", amount, recipient: TO, chainId: 1, token: "ETH" },
    )
  })
})

describe("selectInvestWithdrawProblem", () => {
  const answered: Lookup<InvestWithdrawQuote> = { status: "answered", value: QUOTE }
  const failed: Lookup<InvestWithdrawQuote> = { status: "failed", error: new Error("reverted") }
  const noTips = () => undefined
  const outOfRange = (data: Record<string, string>): Lookup<InvestWithdrawQuote> => ({
    status: "failed",
    error: new WalletError("withdraw.bridgeOutOfRange", "out", { data }),
  })
  const problem = (
    amount: bigint | undefined,
    units: bigint | undefined,
    quote: Lookup<InvestWithdrawQuote> = answered,
    tipsOf: (error: unknown) => bigint | undefined = noTips,
  ) => selectInvestWithdrawProblem({ amount, units, cap: CAP }, quote, tipsOf)

  it.each([
    ["an amount the balance and the limit cover", problem(E18, 2n * E18), undefined],
    ["no amount typed", problem(undefined, E18, failed), undefined],
    ["more than the balance holds", problem(2n * E18, E18), { kind: "overspent" }],
    ["more than one withdrawal takes", problem(CAP + 1n, 5n * E18), { kind: "limit" }],
    ["a balance not read yet", problem(CAP + 1n, undefined), { kind: "limit" }],
    ["fees that leave nothing", problem(50n, E18, failed, () => 100n), { kind: "fee", fee: 100n }],
    ["a quote that failed", problem(E18, E18, failed), { kind: "unquoted" }],
    [
      "a bridge's least, as the burn that fits",
      problem(E18, E18, outOfRange({ least: "40" })),
      { kind: "range", least: 40n },
    ],
    [
      "a bridge's most, as the burn that fits",
      problem(E18, E18, outOfRange({ most: "90" })),
      { kind: "range", most: 90n },
    ],
    ["a quote on its way", problem(E18, E18, { status: "waiting", late: false }), undefined],
  ])("reads %s", (_name, read, expected) => {
    expect(read).toEqual(expected)
  })
})

describe("investFigures", () => {
  it("writes an amount beside its worth once the price is read", () => {
    const usd = 2_000n * 10n ** BigInt(USD_PRICE_DECIMALS)
    const { figure, priced } = investFigures("ETH", 18, { usd })
    expect(figure(E18 / 4n)).toBe(assetFigure(E18 / 4n, 18, "ETH"))
    expect(priced(E18 / 4n)).toBe(fmt(copy.priced, { amount: figure(E18 / 4n), usd: "$500.00" }))
  })

  it("writes the figure alone while the price is unread, and no figure for an unknown amount", () => {
    const { figure, priced } = investFigures("ETH", 18, undefined)
    expect(priced(E18 / 4n)).toBe(figure(E18 / 4n))
    expect(figure(undefined)).toBe(copy.noFigure)
  })
})

describe("selectInvestWithdrawLines", () => {
  const TO = "0x7777777777777777777777777777777777777777"
  const figures = {
    figure: (atomic: bigint | undefined) => (atomic === undefined ? "--" : `${atomic} ETH`),
    priced: (atomic: bigint | undefined) => (atomic === undefined ? "--" : `${atomic} ETH ($)`),
  }
  const lines = (over: Partial<Parameters<typeof selectInvestWithdrawLines>[0]> = {}) =>
    selectInvestWithdrawLines({
      address: TO,
      screening: { status: "compliant", late: false },
      typedError: undefined,
      problem: undefined,
      quoted: undefined,
      cap: 9n,
      figures,
      onEthereum: true,
      ...over,
    })

  it.each<
    [string, Partial<Parameters<typeof selectInvestWithdrawLines>[0]>, string | undefined, boolean]
  >([
    ["nothing for a cleared address", {}, undefined, false],
    [
      "nothing before an address is typed",
      { address: " ", screening: undefined },
      undefined,
      false,
    ],
    ["an address that is not one", { address: "0x12" }, copy.address.invalid, false],
    [
      "a blocked address",
      { screening: { status: "blocked", late: false } },
      copy.address.blocked,
      false,
    ],
    [
      "nothing while a check is in progress",
      { screening: { status: "screening", late: false } },
      undefined,
      false,
    ],
    [
      "a check past its wait as unchecked",
      { screening: { status: "screening", late: true } },
      copy.address.unchecked,
      true,
    ],
    [
      "a check that failed as unchecked",
      { screening: { status: "error", late: false } },
      copy.address.unchecked,
      true,
    ],
  ])("says %s under the address", (_name, over, line, failed) => {
    const read = lines(over)
    expect(read.addressLine).toBe(line)
    expect(read.screenFailed).toBe(failed)
  })

  it.each<[string, InvestAddressScreening | undefined, boolean]>([
    ["waits while a check is in progress", { status: "screening", late: false }, true],
    ["stops waiting once a check is late", { status: "screening", late: true }, false],
    ["stops waiting once the address is cleared", { status: "compliant", late: false }, false],
    ["does not wait before an address is checked", undefined, false],
  ])("%s", (_name, screening, checking) => {
    expect(lines({ screening }).checking).toBe(checking)
  })

  it.each<[string, Partial<Parameters<typeof selectInvestWithdrawLines>[0]>, string | undefined]>([
    ["nothing for an amount that fits", {}, undefined],
    ["the typed amount's error first", { typedError: "Bad", problem: { kind: "limit" } }, "Bad"],
    ["the balance when overspent", { problem: { kind: "overspent" } }, copy.overspent],
    [
      "the limit per withdrawal",
      { problem: { kind: "limit" } },
      fmt(copy.limit, { limit: "9 ETH" }),
    ],
    [
      "the fee the amount must pass",
      { problem: { kind: "fee", fee: 3n } },
      fmt(copy.feeNotCovered, { fee: "3 ETH" }),
    ],
    ["a fee over the amount with no figure", { problem: { kind: "fee" } }, copy.feeOverAmount],
    ["a quote that failed", { problem: { kind: "unquoted" } }, copy.unquoted],
    [
      "a bridge's quote that failed, without blaming the address",
      { problem: { kind: "unquoted" }, onEthereum: false },
      copy.unquotedBridge,
    ],
    [
      "the least the bridge takes",
      { problem: { kind: "range", least: 4n } },
      fmt(copy.bridgeLeast, { least: "4 ETH" }),
    ],
    [
      "the most the bridge takes",
      { problem: { kind: "range", most: 8n } },
      fmt(copy.bridgeMost, { most: "8 ETH" }),
    ],
  ])("says %s about the amount", (_name, over, line) => {
    expect(lines(over).problemLine).toBe(line)
  })

  it("prices every fee and what arrives, listing the protocol fee", () => {
    const read = lines({ quoted: QUOTE })
    expect(read.fee).toEqual({
      label: copy.fee,
      value: figures.priced(100n),
      rows: [
        { label: copy.feeBreakdown.network, value: figures.priced(30n) },
        { label: copy.feeBreakdown.protocol, value: figures.priced(70n) },
      ],
    })
    expect(read.receives).toEqual({ label: copy.receives, value: figures.priced(QUOTE.receives) })
  })

  it("lists the bridge's fee between the network and protocol fees of a withdrawal to another network", () => {
    const read = lines({ quoted: { ...QUOTE, bridgeFee: 5n } })
    expect(read.fee).toEqual({
      label: copy.fee,
      value: figures.priced(105n),
      rows: [
        { label: copy.feeBreakdown.network, value: figures.priced(30n) },
        { label: copy.feeBreakdown.bridge, value: figures.priced(5n) },
        { label: copy.feeBreakdown.protocol, value: figures.priced(70n) },
      ],
    })
  })

  it("writes no figure and no fee rows before a quote", () => {
    const read = lines()
    expect(read.fee).toEqual({ label: copy.fee, value: figures.priced(undefined) })
    expect(read.receives.value).toBe(figures.priced(undefined))
  })
})

describe("investWithdrawTransition", () => {
  const form: InvestWithdrawState = { phase: "form" }
  const review: InvestWithdrawState = { phase: "review" }
  const working: InvestWithdrawState = { phase: "working" }

  it("walks the form to the review to the burn, and back from the review", () => {
    expect(investWithdrawTransition(form, { type: "review" })).toEqual(review)
    expect(investWithdrawTransition(review, { type: "back" })).toEqual(form)
    expect(investWithdrawTransition(review, { type: "confirm" })).toEqual(working)
  })

  it("returns a burn that did not go out to the review, saying when the fees rose", () => {
    expect(investWithdrawTransition(working, { type: "stopped" })).toEqual(review)
    expect(investWithdrawTransition(working, { type: "stopped", requoted: true })).toEqual({
      phase: "review",
      requoted: true,
    })
    // A fresh review of the new quote drops the notice.
    expect(
      investWithdrawTransition({ phase: "review", requoted: true }, { type: "confirm" }),
    ).toEqual(working)
  })

  it.each([
    [form, { type: "confirm" }],
    [form, { type: "back" }],
    [working, { type: "review" }],
    [working, { type: "back" }],
    [review, { type: "stopped" }],
  ] as const)("ignores an event its step does not take: %o on %o", (state, event) => {
    expect(investWithdrawTransition(state, event)).toBe(state)
  })
})
