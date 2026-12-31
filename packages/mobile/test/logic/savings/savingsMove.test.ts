import assert from "node:assert/strict"
import { test } from "node:test"
import type { SavingsMoveQuote } from "@obsidion/mobile-engine/protocol"
import {
  amountHead,
  askKey,
  availableText,
  doneRows,
  doneWords,
  feeNote,
  formOnVault,
  heldFigure,
  maxOffered,
  maxText,
  moveAsk,
  moveFailure,
  moveFailureWords,
  moveRequest,
  movingWords,
  offeredVault,
  priceState,
  quoteSource,
  problemWords,
  shownQuote,
  sourceQuote,
  vaultChoices,
  reviewable,
  reviewHead,
  reviewProblems,
  reviewRows,
  reviewTerms,
} from "../../../src/logic/savings/savingsMove.ts"

const usd = (dollars: number) => ({ atomic: String(Math.round(dollars * 1e6)), decimals: 6 })
const SKY = {
  id: "sky",
  name: "Sky Savings Rate",
  terms: {
    provider: "Sky",
    links: [
      { label: "Terms of Use", url: "https://sky.money/terms" },
      { label: "User Risks", url: "https://sky.money/risks" },
    ],
  },
}
const LINES = [{ id: "sky", terms: [], rateText: "4.75%" }] as never

/** Paper's S2: $1,000 into Sky with an $0.84 fee on top. */
const IN: SavingsMoveQuote = {
  direction: "in",
  vault: SKY,
  available: usd(4820.15),
  max: usd(4819.31),
  feeOnTop: true,
  price: { leaves: usd(1000.84), lands: usd(1000), fee: usd(0.84) },
  choices: ["sky"],
  problems: [],
}
/** Paper's S3: $500 out of Sky, its $0.62 fee off what lands. */
const OUT: SavingsMoveQuote = {
  direction: "out",
  vault: { id: "sky", name: "Sky Savings Rate" },
  available: usd(7800),
  max: usd(7800),
  feeOnTop: false,
  price: { leaves: usd(500), lands: usd(499.38), fee: usd(0.62) },
  choices: ["sky"],
  problems: [],
}

test("the form asks the page for the typed figure, or MAX", () => {
  assert.deepEqual(moveAsk("in", { amount: "1000", max: false }), {
    direction: "in",
    amount: "1000.00",
  })
  // A phone's decimal pad types a comma in some regions.
  assert.deepEqual(moveAsk("in", { amount: "12,5", max: false }), {
    direction: "in",
    amount: "12.50",
  })
  assert.deepEqual(moveAsk("out", { amount: "", max: true }), {
    direction: "out",
    amount: "",
    max: true,
  })
})

test("the form names the vault the person picked, and none until they pick one", () => {
  assert.deepEqual(moveAsk("in", { amount: "5", max: false }, "steak"), {
    direction: "in",
    holding: "steak",
    amount: "5.00",
  })
  assert.equal("holding" in moveAsk("out", { amount: "5", max: false }), false)
})

test("the person picks among the vaults the quote offers, in its order", () => {
  const lines = [{ id: "sky" }, { id: "steak" }, { id: "old" }] as never
  const both = { ...IN, choices: ["steak", "sky"] }
  assert.deepEqual(vaultChoices("in", both, lines), [{ id: "steak" }, { id: "sky" }])
  // One vault leaves nothing to pick, and the head names it.
  assert.deepEqual(vaultChoices("in", IN, lines), [])
  assert.deepEqual(vaultChoices("in", undefined, lines), [])
  assert.deepEqual(vaultChoices("in", both, undefined), [])
  // Savings that only lets money out turns a move in out: its vaults are no choice for Add.
  assert.deepEqual(vaultChoices("in", { ...OUT, choices: ["sky", "steak"] }, lines), [])
})

test("a vault the quote no longer offers is dropped, and the page picks one", () => {
  const both = { ...IN, choices: ["sky", "steak"] }
  assert.equal(offeredVault("in", "steak", both), "steak")
  assert.equal(offeredVault("in", "old", both), undefined)
  assert.equal(offeredVault("in", undefined, both), undefined)
  // Until the quote is read, or while it turned the other way, the pick stands.
  assert.equal(offeredVault("in", "old", undefined), "old")
  assert.equal(offeredVault("in", "old", { ...OUT, choices: ["sky"] }), "old")
})

test("the amount step shows another vault's quote only until the picked one's is read", () => {
  const steak = { ...IN, vault: { id: "steak" } }
  assert.equal(shownQuote("steak", steak, IN), steak)
  assert.equal(shownQuote(undefined, undefined, IN), IN)
  assert.equal(shownQuote("sky", undefined, IN), IN)
  assert.equal(shownQuote("steak", undefined, IN), undefined)
})

test("moving in, a change of vault keeps the Wallet's figures while the vault is priced", () => {
  const steak = { ...IN, vault: { id: "steak" }, choices: ["sky", "steak"] }
  const source = sourceQuote("in", "steak", undefined, IN)
  assert.equal(source, IN)
  assert.equal(
    availableText("in", heldFigure("in", "steak", source, LINES)),
    "Available in Wallet: $4,820.15",
  )
  assert.equal(maxText(source), "4819.31")
  // The new vault's quote then names the same Wallet.
  assert.equal(sourceQuote("in", "steak", steak, IN), steak)
  assert.equal(
    availableText("in", heldFigure("in", "steak", steak, LINES)),
    "Available in Wallet: $4,820.15",
  )
  // A quote the page turned the other way holds nothing for a move in, nor does its reply.
  assert.equal(sourceQuote("in", "steak", undefined, OUT), undefined)
  assert.equal(sourceQuote("in", "steak", OUT, OUT), undefined)
  assert.equal(maxOffered(undefined, heldFigure("in", "steak", undefined, LINES)), false)
})

test("moving out, a change of vault shows its worth at once, from its Savings line", () => {
  const lines = [
    { id: "sky", balance: usd(7800), terms: [] },
    { id: "steak", balance: usd(3606.8), terms: [] },
  ] as never
  // Sky's last quote is no source for Steakhouse, whose line stands until its quote comes.
  const source = sourceQuote("out", "steak", undefined, OUT)
  assert.equal(source, undefined)
  assert.equal(
    availableText("out", heldFigure("out", "steak", source, lines)),
    "Available: $3,606.80",
  )
  assert.equal(maxText(source), undefined)
  // Its quote then shows the same figure, and MAX's.
  const steak = { ...OUT, vault: { id: "steak" }, available: usd(3606.8), max: usd(3606.8) }
  assert.equal(
    availableText("out", heldFigure("out", "steak", steak, lines)),
    "Available: $3,606.80",
  )
  assert.equal(maxText(sourceQuote("out", "steak", steak, OUT)), "3606.80")
  // Back on Sky, its last quote holds again, as it does before the page picks a vault.
  assert.equal(sourceQuote("out", "sky", undefined, OUT), OUT)
  assert.equal(sourceQuote("out", undefined, undefined, OUT), OUT)
  // Before the page picks a vault, no line stands for it.
  assert.equal(heldFigure("out", undefined, undefined, lines), undefined)
})

test("Review spins until the page prices this ask and reads, as after a change of vault", () => {
  const form = { amount: "5", max: false }
  for (const direction of ["in", "out"] as const) {
    const sky = askKey(moveAsk(direction, form, "sky"))
    const steak = askKey(moveAsk(direction, form, "steak"))
    const replied = { key: sky, source: "read" }
    assert.deepEqual(priceState(replied, sky, "read", false), { fresh: true, pricing: false })
    assert.deepEqual(priceState(replied, steak, "read", false), { fresh: false, pricing: true })
    // A balance or a vault's figures read again price the same ask again.
    assert.deepEqual(priceState(replied, sky, "read again", false), { fresh: false, pricing: true })
    assert.deepEqual(priceState(undefined, sky, "read", false), { fresh: false, pricing: true })
    // From its confirm, the move holds the price its review showed, so nothing spins.
    assert.deepEqual(priceState(replied, steak, "read", true), { fresh: false, pricing: false })
  }
})

test("a change of vault keeps MAX moving in, the Wallet's figure, and not moving out", () => {
  const max = { amount: "4819.31", max: true }
  assert.equal(formOnVault("in", max), max)
  assert.deepEqual(formOnVault("out", max), { amount: "4819.31", max: false })
  const typed = { amount: "5", max: false }
  assert.deepEqual(formOnVault("out", typed), typed)
})

test("Max shows once the page says what it moves, or while an unquoted vault holds money", () => {
  const cases: [
    string,
    SavingsMoveQuote | undefined,
    ReturnType<typeof usd> | undefined,
    boolean,
  ][] = [
    ["a quote with its max", IN, IN.available, true],
    ["a quote with no max", { ...OUT, max: undefined }, OUT.available, false],
    ["an unquoted vault's Savings line", undefined, usd(3606.8), true],
    ["an unquoted vault that holds nothing", undefined, usd(0), false],
    ["nothing known yet", undefined, undefined, false],
  ]
  for (const [name, source, held, offered] of cases)
    assert.equal(maxOffered(source, held), offered, name)
})

test("the amount step names the vault: what it earns moving in, where it comes from moving out", () => {
  assert.deepEqual(amountHead("in", IN, LINES), {
    title: "Add to Savings",
    subtitle: "Earns 4.75% a year in Sky Savings Rate",
  })
  assert.deepEqual(amountHead("in", IN), {
    title: "Add to Savings",
    subtitle: "Into Sky Savings Rate",
  })
  assert.deepEqual(amountHead("out", OUT, LINES), {
    title: "Move to Wallet",
    subtitle: "From Sky Savings Rate",
  })
  assert.deepEqual(amountHead("in", undefined), { title: "Add to Savings" })
  assert.equal(availableText("in", IN.available), "Available in Wallet: $4,820.15")
  assert.equal(availableText("out", OUT.available), "Available: $7,800.00")
  assert.equal(maxText(IN), "4819.31")
})

test("the fee is noted only where it comes off what lands: moving out or MAX in", () => {
  assert.equal(feeNote("in", false), undefined)
  assert.equal(feeNote("in", true), "The network fee comes off what lands in Savings.")
  assert.equal(feeNote("out", false), "The network fee comes off what lands in your Wallet.")
})

test("each problem reads in the app's words, with the figures it names", () => {
  const cases: [Parameters<typeof problemWords>[0], "in" | "out", string][] = [
    [{ kind: "noTerms" }, "in", "Money can't move into this vault: its terms aren't available."],
    [
      { kind: "overVault" },
      "out",
      "That's more than this vault holds. Enter a lower amount or pick another vault.",
    ],
    [{ kind: "overspent" }, "in", "That's more than your Wallet holds."],
    [{ kind: "overspent" }, "out", "That's more than Savings holds."],
    [
      { kind: "feeOverspent", amount: usd(4821.004) },
      "in",
      "Your Wallet doesn't cover this plus the network fee ($4,821.01 in all).",
    ],
    [
      { kind: "limit", limit: "public" },
      "in",
      "That's over zk.money's limit per move, fees included.",
    ],
    [{ kind: "limit", limit: "protocol" }, "out", "That's over the network's maximum per move."],
    [{ kind: "price", fee: usd(2.5) }, "out", "This amount doesn't cover the network fee ($2.50)."],
    [
      { kind: "price" },
      "in",
      "The network fee can't be read right now. Check your connection and try again.",
    ],
  ]
  for (const [problem, direction, words] of cases)
    assert.equal(problemWords(problem, direction), words, problem.kind)
})

test("the review shows the shortfall and the price's error, else the first problem", () => {
  const quote = {
    ...IN,
    problems: [{ kind: "limit", limit: "protocol" }, { kind: "overspent" }, { kind: "price" }],
  } as SavingsMoveQuote
  assert.deepEqual(reviewProblems(quote, "in"), [
    "That's more than your Wallet holds.",
    "The network fee can't be read right now. Check your connection and try again.",
  ])
  assert.deepEqual(
    reviewProblems({ ...IN, problems: [{ kind: "limit", limit: "protocol" }] }, "in"),
    ["That's over the network's maximum per move."],
  )
  assert.deepEqual(reviewProblems(IN, "in"), [])
})

test("the review signs each figure by its effect, and shows what lands as a credit", () => {
  assert.deepEqual(reviewHead("in", IN, LINES), {
    title: "Add $1,000.00 to Savings?",
    subtitle: "Into Sky Savings Rate · 4.75% a year",
  })
  assert.deepEqual(reviewRows(IN, "in"), [
    { label: "Amount", value: "-$1,000.00" },
    { label: "Network fee", value: "-$0.84" },
    { label: "Leaves Wallet", value: "-$1,000.84" },
    { label: "Lands in Savings", value: "+$1,000.00", credit: true },
    { label: "Arrives in", value: "About 40 min" },
  ])
  assert.deepEqual(reviewHead("out", OUT, LINES), {
    title: "Move $500.00 to Wallet?",
    subtitle: "From Sky Savings Rate",
  })
  assert.deepEqual(reviewRows(OUT, "out"), [
    { label: "Leaves Savings", value: "-$500.00" },
    { label: "Network fee", value: "-$0.62" },
    { label: "Lands in Wallet", value: "+$499.38", credit: true },
    { label: "Arrives in", value: "About 40 min" },
  ])
  assert.deepEqual(reviewRows({ ...IN, price: undefined }, "in"), [])
})

test("the move on its way names what left and what lands", () => {
  assert.equal(movingWords(IN, "in"), "Adding $1,000.00 to Savings")
  assert.equal(movingWords(OUT, "out"), "Moving $500.00 to Wallet")
  assert.deepEqual(doneWords(OUT, "out"), {
    title: "On its way to Wallet",
    body: "Your $499.38 lands in about 40 min. You can spend it once it's in your Wallet.",
  })
  assert.deepEqual(doneRows(IN, "in"), [
    { label: "Left Wallet", value: "-$1,000.84" },
    { label: "Lands in Savings", value: "+$1,000.00", credit: true },
  ])
})

test("a move in goes once the vault's terms are accepted, whether ticked now or remembered", () => {
  const ask = moveAsk("in", { amount: "1000", max: false })
  assert.equal(moveRequest(ask, IN, undefined), undefined)
  assert.deepEqual(reviewTerms("in", IN), SKY.terms)
  assert.deepEqual(moveRequest(ask, IN, "sky"), {
    ...ask,
    direction: "in",
    holding: "sky",
    terms: "sky",
  })
  // Once remembered for this vault, the review hides the terms box and confirms without ticking.
  const remembered: SavingsMoveQuote = { ...IN, vault: { ...SKY, termsAccepted: true } }
  assert.equal(reviewTerms("in", remembered), undefined)
  assert.deepEqual(moveRequest(ask, remembered, undefined), {
    ...ask,
    direction: "in",
    holding: "sky",
    terms: "sky",
  })
  // Even if marked accepted, a vault without terms words still cannot take funds.
  assert.equal(
    moveRequest(ask, { ...IN, vault: { id: "sky", termsAccepted: true } }, "sky"),
    undefined,
  )
  // Terms ticked for one vault never stand for another's.
  assert.equal(moveRequest(ask, { ...IN, vault: { ...SKY, id: "fea-sky" } }, "sky"), undefined)
  const out = moveAsk("out", { amount: "500", max: false })
  assert.equal(reviewTerms("out", OUT), undefined)
  // The move goes through the vault its review named, whichever the page would pick by then.
  assert.deepEqual(moveRequest(out, OUT, undefined), { ...out, direction: "out", holding: "sky" })
})

test("a move's price is read again once the balance or a vault's figures change", () => {
  const balance = { atomic: "4820150000", decimals: 6, complete: true }
  const line = { id: "sky", open: true, terms: [], rate: "48000000000000000" }
  const opened = quoteSource(undefined, [line])
  const read = quoteSource(balance, [{ ...line, balance: { atomic: "7800000000", decimals: 6 } }])
  assert.notEqual(opened, read)
  assert.notEqual(read, quoteSource({ ...balance, atomic: "1" }, [line]))
  // A vault's name doesn't change what the move prices.
  assert.equal(opened, quoteSource(undefined, [{ ...line, name: "Sky Savings Rate" }]))
})

test("a move waits for the balance it leaves to be read, and prices again once it is", () => {
  const ask = moveAsk("in", { amount: "1000", max: false })
  assert.equal(reviewable(ask, { ...IN, available: undefined }), false)
  const empty = { atomic: "0", complete: false }
  assert.notEqual(
    quoteSource({ ...empty, rebuilding: true }, undefined),
    quoteSource(empty, undefined),
  )
})

test("a move failed by the page's reply, or later by Wallet's payment once its burn is dropped", () => {
  const refused = { code: "move.quoteChanged" }
  const dropped = { code: "tx.dropped" }
  const move = { kind: "moveSavings", amount: "25", move: "in", since: 1 } as const
  const failed = { ...move, step: "failed", during: "sent", failure: dropped } as never
  const sent = { ...move, step: "sent" } as never
  assert.equal(moveFailure(refused as never, undefined), refused)
  assert.equal(moveFailure(undefined, failed), dropped)
  assert.equal(moveFailure(undefined, sent), undefined)
  assert.equal(moveFailure(undefined, { ...(failed as object), kind: "send" } as never), undefined)
})

test("a move can't go unpriced, with a problem, or once the page offers only the other direction", () => {
  const ask = moveAsk("in", { amount: "1000", max: false })
  assert.equal(reviewable(ask, IN), true)
  assert.equal(reviewable(moveAsk("in", { amount: "", max: false }), IN), false)
  assert.equal(reviewable(moveAsk("in", { amount: "", max: true }), IN), true)
  for (const quote of [
    undefined,
    { ...IN, price: undefined },
    { ...IN, problems: [{ kind: "overspent" as const }] },
    { ...IN, direction: "out" as const },
  ]) {
    assert.equal(reviewable(ask, quote), false)
    assert.equal(moveRequest(ask, quote, "sky"), undefined)
  }
})

test("a failed move says whether money moved", () => {
  const general = "Something went wrong."
  const words = (code: string, direction: "in" | "out" = "in", reached = false) =>
    moveFailureWords({ code } as never, { direction, reached, general })
  assert.equal(
    words("tx.failed", "in", true),
    "Your move may have gone through. Check Activity before you try again.",
  )
  assert.equal(
    words("move.quoteChanged"),
    "The network fee went up since your review. Nothing moved. Check the new fee, then confirm again.",
  )
  assert.equal(words("move.exitOnly"), "This vault no longer takes money. Nothing moved.")
  assert.equal(words("move.overspent", "out"), "That's more than Savings holds now. Nothing moved.")
  assert.equal(
    words("move.overNetworkLimit", "out"),
    "That's over the network's maximum per move. Nothing moved.",
  )
  assert.equal(
    words("withdraw.overPublicLimit"),
    "That's over zk.money's limit per move, fees included. Nothing moved.",
  )
  assert.equal(words("tx.failed"), "The move didn't go through. Your money stays where it is.")
  // The page went away before it answered: the general words say the move may still finish.
  assert.equal(words("wallet.lost"), general)
  assert.equal(words("invariant"), "Something went wrong. Nothing moved.")
})
