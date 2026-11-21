import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineFailure, EngineState } from "@obsidion/mobile-engine/protocol"
import { afterSignIn, asking, IDLE, type SignIn } from "../signIn/signIn.ts"
import { LONG_SYNC_MS, SLOW_FIND_MS, wayIn } from "../wayIn/wayIn.ts"
import { earlyAsk, tilePage, walletShows, type TilePage } from "./tilePage.ts"

const NOW = 1_800_000_000_000
const TAG = "maya"
const REMEMBERED = { tag: TAG, credentialId: "cred-maya" }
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
const OFFLINE: EngineState = {
  ...page,
  wallet: "failed",
  failure: { code: "unknown", detail: "Load failed", unreachable: true },
}
const BROKEN: EngineState = { ...page, wallet: "failed", failure: { code: "config.invalid" } }
const ASKED = asking(NOW - 4_000)
const CLOSED = afterSignIn(undefined)
const failed = (failure: EngineFailure) => afterSignIn({ ok: false, failure })
const NO_WALLET = failed({
  code: "account.unlockFailed",
  refusal: { name: "NoWalletForPasskeyError", message: "Try the passkey you signed up with." },
})
const NO_PASSKEY = failed({ code: "passkey.none" })
const UNREACHABLE = failed({ code: "unknown", unreachable: true })
const NOT_READY = failed({ code: "wallet.notReady" })
const step = (state: EngineState, at: NonNullable<EngineState["signIn"]>["step"], ago: number) => ({
  ...state,
  signIn: { step: at, since: NOW - ago },
})
const ACCOUNT = { address: "0x1f", tag: TAG }
const opened = (ago: number): EngineState => ({
  ...READY,
  account: { ...ACCOUNT, openedAt: NOW - ago },
})

const page1 = (state: EngineState | undefined, signIn: SignIn, tag?: string, signUp = true) =>
  tilePage(wayIn(state, signIn, NOW), { tag, signUp })

/** p1.png's frames, left to right, and the states between them. */
const cases: [what: string, TilePage, TilePage][] = [
  [
    "a returning launch, booting with nothing asked yet",
    page1(undefined, IDLE, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["now", "next", "next", "next"],
      words: "starting",
      links: [],
    },
  ],
  [
    "a returning boot that can't reach the network",
    page1(OFFLINE, IDLE, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["warn", "next", "next", "next"],
      words: "offline",
      links: [],
    },
  ],
  [
    "a returning boot that failed another way",
    page1(BROKEN, IDLE, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["warn", "next", "next", "next"],
      words: "retrying",
      links: [],
    },
  ],
  [
    "the returning sign-in page",
    page1(READY, IDLE, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["done", "next", "next", "next"],
      words: "welcomeBack",
      primary: "logInAs",
      links: ["another", "notYou"],
    },
  ],
  [
    "the passkey sheet up",
    page1(READY, ASKED, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["done", "now", "next", "next"],
      words: "welcomeBack",
      primary: "waiting",
      links: ["another", "notYou"],
    },
  ],
  [
    "the passkey sheet up early, while the wallet boots",
    page1(LOADING, ASKED, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["now", "now", "next", "next"],
      words: "welcomeBack",
      primary: "waiting",
      links: ["another", "notYou"],
    },
  ],
  [
    "the passkey sheet up while the boot can't reach the network",
    page1(OFFLINE, ASKED, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["warn", "now", "next", "next"],
      words: "offline",
      primary: "waiting",
      links: ["another", "notYou"],
    },
  ],
  [
    "the passkey sheet closed",
    page1(READY, CLOSED, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["done", "next", "next", "next"],
      words: "welcomeBack",
      primary: "logInAs",
      links: ["another", "notYou"],
      pill: "closed",
    },
  ],
  [
    "the passkey sheet closed while the wallet boots",
    page1(LOADING, CLOSED, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["now", "next", "next", "next"],
      words: "welcomeBack",
      primary: "logInAs",
      links: ["another", "notYou"],
      pill: "closed",
    },
  ],
  [
    "another passkey that opens no wallet",
    page1(READY, NO_WALLET, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["done", "bad", "next", "next"],
      words: "noWallet",
      primary: "tryAgain",
      links: ["logInAs", "notYou"],
    },
  ],
  [
    "a sign-in the network didn't answer",
    page1(READY, UNREACHABLE, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["done", "warn", "next", "next"],
      words: "unreachable",
      primary: "logInAs",
      links: ["another", "notYou"],
    },
  ],
  [
    "the remembered passkey isn't on this phone",
    page1(READY, NO_PASSKEY, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["done", "bad", "next", "next"],
      words: "noPasskey",
      primary: "logInAs",
      links: ["another", "notYou"],
    },
  ],
  [
    "a sign-in that failed another way",
    page1(READY, NOT_READY, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["done", "bad", "next", "next"],
      words: "failed",
      primary: "logInAs",
      links: ["another", "notYou"],
    },
  ],
  [
    "a passkey that answered while the wallet boots",
    page1(step(LOADING, "waiting", 1_000), ASKED, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["now", "done", "next", "next"],
      words: "confirmed",
      links: [],
    },
  ],
  [
    "a passkey that answered while the boot can't reach the network",
    page1(step(OFFLINE, "waiting", 1_000), ASKED, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["warn", "done", "next", "next"],
      words: "offline",
      links: [],
    },
  ],
  [
    "finding the account",
    page1(step(READY, "finding", 3_000), ASKED, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["done", "done", "now", "next"],
      words: "finding",
      links: [],
    },
  ],
  [
    "finding the account on a slow network",
    page1(step(READY, "finding", SLOW_FIND_MS + 9_000), ASKED, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["done", "done", "warn", "next"],
      words: "slowFinding",
      links: [],
    },
  ],
  [
    "clearing another account from the phone",
    page1(step(LOADING, "clearing", 1_000), ASKED, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["done", "done", "now", "next"],
      words: "clearing",
      links: [],
    },
  ],
  [
    "opening the wallet",
    page1(step(READY, "opening", 1_000), ASKED, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["done", "done", "now", "next"],
      words: "opening",
      links: [],
    },
  ],
  [
    "the first balance read",
    page1(opened(5_000), IDLE, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["done", "done", "done", "now"],
      words: "reading",
      links: [],
    },
  ],
  [
    "a long first sync",
    page1(opened(LONG_SYNC_MS + 42_000), IDLE, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["done", "done", "done", "now"],
      words: "reading",
      links: [],
      syncingMs: LONG_SYNC_MS + 42_000,
    },
  ],
  [
    "a first run's landing, while the wallet boots",
    page1(LOADING, IDLE),
    { firstRun: true, words: "landing", primary: "logIn", secondary: "create", links: [] },
  ],
  [
    "a first run's landing",
    page1(READY, IDLE),
    { firstRun: true, words: "landing", primary: "logIn", secondary: "create", links: [] },
  ],
  [
    "a first run's landing while the boot can't reach the network",
    page1(OFFLINE, IDLE),
    {
      firstRun: true,
      words: "landing",
      primary: "logIn",
      secondary: "create",
      links: [],
      pill: "offline",
    },
  ],
  [
    "a first run with no passkey on the phone",
    page1(READY, NO_PASSKEY),
    { firstRun: true, words: "noPasskey", primary: "create", secondary: "otherDevice", links: [] },
  ],
  [
    "a first run whose passkey opens no wallet",
    page1(READY, NO_WALLET),
    { firstRun: true, words: "noWallet", primary: "tryAgain", secondary: "create", links: [] },
  ],
  [
    "a first run with the passkey sheet up",
    page1(LOADING, ASKED),
    {
      firstRun: true,
      track: ["now", "now", "next", "next"],
      words: "landing",
      primary: "waiting",
      secondary: "create",
      links: [],
    },
  ],
  [
    "a first run's passkey sheet closed",
    page1(READY, CLOSED),
    {
      firstRun: true,
      words: "landing",
      primary: "logIn",
      secondary: "create",
      links: [],
      pill: "closed",
    },
  ],
  [
    "a first run finding the account",
    page1(step(READY, "finding", 3_000), ASKED),
    { firstRun: true, track: ["done", "done", "now", "next"], words: "finding", links: [] },
  ],
  [
    "a first run's balance read, once the account it opened is remembered",
    page1(opened(5_000), IDLE, TAG),
    {
      firstRun: false,
      tag: TAG,
      track: ["done", "done", "done", "now"],
      words: "reading",
      links: [],
    },
  ],
  [
    "a first run on a build with no sign-up to open",
    page1(READY, IDLE, undefined, false),
    { firstRun: true, words: "landing", primary: "logIn", links: [] },
  ],
  [
    "a first run with no passkey, on a build with no sign-up to open",
    page1(READY, NO_PASSKEY, undefined, false),
    { firstRun: true, words: "noPasskey", primary: "otherDevice", links: [] },
  ],
  [
    "a returning page whose app can't run the wallet",
    tilePage(wayIn(undefined, IDLE, NOW), { tag: TAG, signUp: true, problem: true }),
    { firstRun: false, tag: TAG, words: "problem", links: [] },
  ],
]

for (const [what, got, expected] of cases) {
  test(`P1's page: ${what}`, () => assert.deepEqual(got, expected))
}

test("a launch asks for the remembered passkey once the page's first state allows it", () => {
  assert.equal(earlyAsk(undefined, REMEMBERED, "prompt"), undefined)
  assert.equal(earlyAsk(LOADING, REMEMBERED, "prompt"), "cred-maya")
  assert.equal(earlyAsk(READY, REMEMBERED, "prompt"), "cred-maya")
  assert.equal(earlyAsk(OFFLINE, REMEMBERED, "prompt"), "cred-maya")
})

test("a launch asks nothing with no remembered account, no passkey prompt, or a sign-in under way", () => {
  assert.equal(earlyAsk(LOADING, undefined, "prompt"), undefined)
  assert.equal(earlyAsk(LOADING, REMEMBERED, "recorded"), undefined)
  assert.equal(earlyAsk(LOADING, REMEMBERED, undefined), undefined)
  assert.equal(earlyAsk(step(LOADING, "waiting", 0), REMEMBERED, "prompt"), undefined)
  assert.equal(earlyAsk({ ...READY, account: ACCOUNT }, REMEMBERED, "prompt"), undefined)
})

test("Wallet shows once the first balance is read, and stays for that account", () => {
  const balance = { atomic: "0", decimals: 6, symbol: "USDC", complete: true }
  assert.equal(walletShows(ACCOUNT, undefined), false)
  assert.equal(walletShows({ ...ACCOUNT, balance }, undefined), true)
  assert.equal(walletShows(ACCOUNT, "0x1f"), true)
  assert.equal(walletShows({ address: "0x2e" }, "0x1f"), false)
})
