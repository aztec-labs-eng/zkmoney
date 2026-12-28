import assert from "node:assert/strict"
import { test } from "node:test"
import type { PaymentRunningStep } from "@obsidion/mobile-engine/protocol"
import { PROTOCOL, type WalletState } from "../../../src/logic/engineClient/engineClient.ts"
import type { EnginePayment } from "../../../src/logic/payment/payment.ts"
import { asksConsent } from "../../../src/logic/consent/consent.ts"

const SIGNED_IN: WalletState = {
  protocol: PROTOCOL,
  build: "b",
  network: "testnet",
  wallet: "ready",
  threads: true,
  prover: "native",
  account: { address: "0x01", tag: "ana" },
  prefs: { hideBalances: false, biometricUnlock: true },
}
const ABOUT = { kind: "send", amount: "5", tag: "leo", since: 0 } as const
const RUNNING: readonly PaymentRunningStep[] = ["preparing", "passkey", "proving", "sending"]

test("asks a signed-in account whose phone never answered", () => {
  assert.equal(asksConsent(SIGNED_IN, undefined, false), true)
})

test("asks once: either answer the phone keeps ends it", () => {
  for (const analyticsConsent of [true, false]) {
    const state = {
      ...SIGNED_IN,
      prefs: { hideBalances: false, biometricUnlock: true, analyticsConsent },
    }
    assert.equal(asksConsent(state, undefined, false), false)
  }
})

test("never asks in the demo, before an account signs in, or of a page that posts no settings", () => {
  assert.equal(asksConsent(SIGNED_IN, undefined, true), false)
  assert.equal(asksConsent(undefined, undefined, false), false)
  assert.equal(asksConsent({ ...SIGNED_IN, account: undefined }, undefined, false), false)
  assert.equal(asksConsent({ ...SIGNED_IN, prefs: undefined }, undefined, false), false)
})

test("waits while a sign-in runs", () => {
  const state: WalletState = { ...SIGNED_IN, signIn: { step: "opening", since: 0 } }
  assert.equal(asksConsent(state, undefined, false), false)
})

test("waits while a payment runs its steps, and asks once it ended", () => {
  for (const step of RUNNING) {
    assert.equal(asksConsent(SIGNED_IN, { ...ABOUT, step }, false), false, step)
  }
  const ended: EnginePayment[] = [
    { ...ABOUT, step: "sent", txHash: "0xab" },
    { ...ABOUT, step: "settled", txHash: "0xab", inBlock: true },
    { ...ABOUT, step: "failed", during: "proving", failure: { code: "tx.failed" } },
  ]
  for (const payment of ended)
    assert.equal(asksConsent(SIGNED_IN, payment, false), true, payment.step)
})
