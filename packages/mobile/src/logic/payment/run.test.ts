import assert from "node:assert/strict"
import { test } from "node:test"
import type { EnginePayment } from "./payment.ts"
import { payRun, runState } from "./run.ts"

const NOW = 1_800_000_000_000
const URL = "https://wallet.test/link#p1"
const FORM = { amount: "25", note: "lunch" }
const paylink = (step: EnginePayment["step"], more: object = {}) =>
  ({
    kind: "createPaylink",
    amount: "25.00",
    url: URL,
    since: NOW + 5,
    step,
    ...more,
  } as EnginePayment)

test("a pay sheet that mounts again resumes the paylink it asked for, with its link", () => {
  const run = payRun(() => NOW)
  run.ask(FORM)
  // The sheet goes while the page pays, and a new one mounts on the same run.
  const again = runState(run.get(), paylink("sending"))
  assert.equal(again.working, true)
  assert.equal(again.link, URL)
  assert.equal(again.confirmation, "pending")
  assert.deepEqual(run.get().form, FORM)
})

test("a reply that comes while the sheet is away is there when it mounts again", () => {
  const run = payRun(() => NOW)
  const ask = run.ask(FORM)
  run.show(URL)
  run.reply(ask, { outcome: { kind: "link", url: URL, asks: false } })
  // iOS ended the page, which empties its Stores: the run still has the link.
  const pending = runState(run.get(), undefined)
  assert.equal(pending.working, false)
  assert.equal(pending.link, URL)
  const landed = runState(run.get(), paylink("settled", { txHash: "0x0e", inBlock: true }))
  assert.equal(landed.link, URL)
  assert.equal(landed.confirmation, "confirmed")
})

test("a send's sheet waits until Wallet takes the send the page says went", () => {
  const run = payRun(() => NOW)
  run.reply(run.ask(FORM), { outcome: { kind: "sent" } })
  assert.equal(runState(run.get(), undefined).working, true)
})

test("a reply to an earlier ask changes nothing, and the form comes back with its amount and note", () => {
  const run = payRun(() => NOW)
  const first = run.ask(FORM)
  run.restart()
  run.reply(first, { failure: { code: "wallet.notReady" } })
  assert.equal(run.get().failure, undefined)
  assert.equal(run.get().askedAt, undefined)
  assert.deepEqual(run.get().form, FORM)
  const { working, link } = runState(run.get(), paylink("sending"))
  assert.equal(working, false)
  assert.equal(link, undefined)
})

test("a paylink that failed after its link showed keeps the link, for the sheet to say it didn't go through", () => {
  const run = payRun(() => NOW)
  const failure = { code: "tx.failed" }
  run.reply(run.ask(FORM), { failure })
  const state = runState(run.get(), paylink("failed", { during: "sent", failure }))
  assert.equal(state.link, URL)
  assert.equal(state.confirmation, "failed")
})
