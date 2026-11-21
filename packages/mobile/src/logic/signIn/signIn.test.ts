import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineState } from "@obsidion/mobile-engine/protocol"
import { afterSignIn, asking, earlyAsk, IDLE } from "./signIn.ts"

const REFUSED = { code: "account.unlockFailed", refusal: { name: "NoWallet", message: "No." } }

test("a sign-in that found the account leaves no message", () => {
  assert.deepEqual(afterSignIn({ ok: true, value: { address: "0x1" } }), IDLE)
})

test("a closed passkey sheet says so, for a screen that answers it", () => {
  assert.deepEqual(afterSignIn(undefined), { busy: false, closed: true })
})

test("a refused sign-in keeps its failure for the screen", () => {
  assert.deepEqual(afterSignIn({ ok: false, failure: REFUSED }), { busy: false, failure: REFUSED })
})

test("a sign-in runs from when it is asked", () => {
  assert.deepEqual(asking(7), { busy: true, since: 7 })
})

const LOADING = {
  protocol: 1,
  build: "b",
  network: "staging",
  threads: true,
  prover: "native",
  prefs: {},
  wallet: "loading",
} as EngineState
const OPEN = { ...LOADING, account: { address: "0x1", tag: "maya", openedAt: 0 } } as EngineState
const launch = { spent: false, remembered: true, prompt: true }

test("a returning launch waits for the page's first state, then asks for the remembered passkey", () => {
  assert.equal(earlyAsk({ ...launch, state: undefined }), "wait")
  assert.equal(earlyAsk({ ...launch, state: LOADING }), "ask")
})

test("the early ask doesn't run when the first state already holds an account", () => {
  assert.equal(earlyAsk({ ...launch, state: OPEN }), "no")
})

test("once spent, a sign-out or a page iOS ended never asks by itself", () => {
  assert.equal(earlyAsk({ ...launch, spent: true, state: LOADING }), "no")
})

test("a phone that remembers no account, or a build that can't prompt, never asks early", () => {
  assert.equal(earlyAsk({ ...launch, remembered: false, state: LOADING }), "no")
  assert.equal(earlyAsk({ ...launch, prompt: false, state: undefined }), "no")
})
