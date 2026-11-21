import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineFailure, EngineState, SignInStep } from "@obsidion/mobile-engine/protocol"
import { afterSignIn, asking, IDLE, type SignIn } from "../signIn/signIn.ts"
import { wayIn } from "../wayIn/wayIn.ts"
import { landing, signUpUrl, type Landing, type LandingContext } from "./landing.ts"

const NOW = 1_800_000_000_000
const page = {
  protocol: 1,
  build: "b",
  network: "staging",
  threads: true,
  prover: "native",
  prefs: { hideBalances: false },
} as const
const LOADING: EngineState = { ...page, wallet: "loading" }
const READY: EngineState = { ...page, wallet: "ready" }
const UNREACHABLE: EngineFailure = { code: "unknown", detail: "Load failed", unreachable: true }
const OFFLINE: EngineState = { ...page, wallet: "failed", failure: UNREACHABLE }
const MISCONFIGURED: EngineFailure = { code: "config.invalid" }
const BROKEN: EngineState = { ...page, wallet: "failed", failure: MISCONFIGURED }
const step = (state: EngineState, at: SignInStep, ago: number): EngineState => ({
  ...state,
  signIn: { step: at, since: NOW - ago },
})
const opened = (ago: number): EngineState => ({
  ...READY,
  account: { address: "0x1f", tag: "maya", openedAt: NOW - ago },
})
const refused = (failure: EngineFailure) => afterSignIn({ ok: false, failure })
const NO_WALLET: EngineFailure = {
  code: "account.unlockFailed",
  refusal: { name: "NoWalletForPasskeyError", message: "Try the passkey you signed up with." },
}
const UNLOCK_FAILED: EngineFailure = {
  code: "account.unlockFailed",
  detail: "The operation couldn't be completed.",
}
const ASKED = asking(NOW - 4_000)
const MAYA: LandingContext = { remembered: "maya" }
const FIRST_RUN: LandingContext = {}

/** Every state P4's sheet draws, by its column's name, then the states between them. */
const cases: [
  what: string,
  state: EngineState | undefined,
  signIn: SignIn,
  LandingContext,
  Landing,
][] = [
  [
    "boot, before the page posts",
    undefined,
    IDLE,
    MAYA,
    { tag: "maya", status: { kind: "booting" }, asking: false },
  ],
  [
    "boot, ~1 s in",
    LOADING,
    IDLE,
    MAYA,
    { tag: "maya", status: { kind: "booting" }, asking: false },
  ],
  [
    "boot, network down",
    OFFLINE,
    IDLE,
    MAYA,
    { tag: "maya", status: { kind: "offline" }, asking: false },
  ],
  [
    "a boot that failed another way",
    BROKEN,
    IDLE,
    MAYA,
    { tag: "maya", status: { kind: "retrying", failure: MISCONFIGURED }, asking: false },
  ],
  ["sign-in page (@maya remembered)", READY, IDLE, MAYA, { tag: "maya", asking: false }],
  ["passkey sheet up", READY, ASKED, MAYA, { tag: "maya", asking: true }],
  [
    "passkey sheet up during the boot",
    LOADING,
    ASKED,
    MAYA,
    { tag: "maya", status: { kind: "booting" }, asking: true },
  ],
  [
    "passkey sheet closed",
    READY,
    afterSignIn(undefined),
    MAYA,
    { tag: "maya", status: { kind: "closed" }, asking: false },
  ],
  [
    "passkey sheet closed during the boot",
    LOADING,
    afterSignIn(undefined),
    MAYA,
    { tag: "maya", status: { kind: "closed" }, asking: false },
  ],
  [
    "a boot that cannot reach the network after the sheet closed",
    OFFLINE,
    afterSignIn(undefined),
    MAYA,
    { tag: "maya", status: { kind: "offline" }, asking: false },
  ],
  [
    "another passkey opens no wallet",
    READY,
    refused(NO_WALLET),
    MAYA,
    { tag: "maya", asking: false, dialog: { kind: "noWallet", failure: NO_WALLET } },
  ],
  [
    "a sign-in that could not reach the network",
    READY,
    refused(UNREACHABLE),
    MAYA,
    { tag: "maya", asking: false, dialog: { kind: "offline" } },
  ],
  [
    "a sign-in that failed another way",
    READY,
    refused(UNLOCK_FAILED),
    MAYA,
    { tag: "maya", asking: false, dialog: { kind: "failed", failure: UNLOCK_FAILED } },
  ],
  [
    "a passkey that answered while the boot runs",
    step(LOADING, "waiting", 2_000),
    ASKED,
    MAYA,
    {
      tag: "maya",
      status: { kind: "booting" },
      asking: false,
      dialog: { kind: "checking", progress: 0.15 },
    },
  ],
  [
    "a passkey that answered while the boot cannot reach the network",
    step(OFFLINE, "waiting", 20_000),
    ASKED,
    MAYA,
    {
      tag: "maya",
      status: { kind: "offline" },
      asking: false,
      dialog: { kind: "checking", progress: 0.15, stall: "offline", elapsedMs: 20_000 },
    },
  ],
  [
    "a passkey that answered while the boot fails another way",
    step(BROKEN, "waiting", 6_000),
    ASKED,
    MAYA,
    {
      tag: "maya",
      status: { kind: "retrying", failure: MISCONFIGURED },
      asking: false,
      dialog: { kind: "checking", progress: 0.15, stall: "retrying", elapsedMs: 6_000 },
    },
  ],
  [
    "finding the account",
    step(READY, "finding", 3_000),
    ASKED,
    MAYA,
    { tag: "maya", asking: false, dialog: { kind: "checking", progress: 0.3 } },
  ],
  [
    "finding account, slow network (0:24)",
    step(READY, "finding", 24_000),
    ASKED,
    MAYA,
    {
      tag: "maya",
      asking: false,
      dialog: { kind: "checking", progress: 0.3, stall: "slow", elapsedMs: 24_000 },
    },
  ],
  [
    "finding the account, called slow from 0:15",
    step(READY, "finding", 15_000),
    ASKED,
    MAYA,
    {
      tag: "maya",
      asking: false,
      dialog: { kind: "checking", progress: 0.3, stall: "slow", elapsedMs: 15_000 },
    },
  ],
  [
    "the moment between the page ending the sign-in and its reply",
    READY,
    ASKED,
    { ...MAYA, answered: true },
    { tag: "maya", asking: false, dialog: { kind: "checking", progress: 0.3 } },
  ],
  [
    "a refusal once the page took up the passkey",
    READY,
    refused(NO_WALLET),
    { ...MAYA, answered: true },
    { tag: "maya", asking: false, dialog: { kind: "noWallet", failure: NO_WALLET } },
  ],
  [
    "clearing another account from this phone, with another passkey",
    step(READY, "clearing", 1_000),
    ASKED,
    MAYA,
    {
      tag: "maya",
      asking: false,
      dialog: { kind: "found", step: "clearing", progress: 0.4, long: false },
    },
  ],
  [
    "opening the wallet",
    step(READY, "opening", 2_000),
    ASKED,
    { ...MAYA, found: "maya" },
    {
      tag: "maya",
      asking: false,
      dialog: { kind: "found", tag: "maya", step: "opening", progress: 0.5, long: false },
    },
  ],
  [
    "reading the first balance",
    opened(5_000),
    IDLE,
    { ...MAYA, found: "maya" },
    {
      tag: "maya",
      asking: false,
      dialog: { kind: "found", tag: "maya", step: "reading", progress: 0.75, long: false },
    },
  ],
  [
    "first sync, 1:12 in",
    opened(72_000),
    IDLE,
    { ...MAYA, found: "maya" },
    {
      tag: "maya",
      asking: false,
      dialog: {
        kind: "found",
        tag: "maya",
        step: "reading",
        progress: 0.75,
        long: true,
        elapsedMs: 72_000,
      },
    },
  ],
  ["first run: no remembered tag", READY, IDLE, FIRST_RUN, { asking: false }],
  [
    "first run: the boot runs",
    LOADING,
    IDLE,
    FIRST_RUN,
    { status: { kind: "booting" }, asking: false },
  ],
  [
    "first run: no passkey on this phone",
    READY,
    refused({ code: "passkey.none" }),
    FIRST_RUN,
    { asking: false, dialog: { kind: "noPasskey" } },
  ],
  [
    "a page the app can't run, whatever the way in",
    step(LOADING, "waiting", 2_000),
    ASKED,
    { ...MAYA, broken: "page protocol 2, app protocol 1" },
    {
      tag: "maya",
      status: { kind: "broken", detail: "page protocol 2, app protocol 1" },
      asking: false,
    },
  ],
]

for (const [what, state, signIn, context, shown] of cases) {
  test(`the landing for ${what}`, () => {
    assert.deepEqual(landing(wayIn(state, signIn, NOW), context), shown)
  })
}

test("Create an account leads to the web wallet of the build's network", () => {
  assert.equal(signUpUrl("auth.zk.money"), "https://wallet.zk.money")
  assert.equal(signUpUrl("staging.zk.money"), "https://wallet.staging.zk.money")
  assert.equal(signUpUrl("localhost"), undefined)
  assert.equal(signUpUrl(undefined), undefined)
})
