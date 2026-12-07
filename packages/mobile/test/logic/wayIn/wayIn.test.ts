import assert from "node:assert/strict"
import { test } from "node:test"
import { afterSignIn, asking, IDLE, type SignIn } from "../../../src/logic/signIn/signIn.ts"
import { LONG_SYNC_MS, SLOW_FIND_MS, wayIn, type WayIn } from "../../../src/logic/wayIn/wayIn.ts"
import type { WalletState } from "../../../src/logic/engineClient/engineClient.ts"

const NOW = 1_800_000_000_000
const page = {
  protocol: 26,
  build: "b",
  network: "staging",
  threads: true,
  prover: "native",
  prefs: { hideBalances: false, biometricUnlock: true },
} as const
const LOADING: WalletState = { ...page, wallet: "loading" }
const READY: WalletState = { ...page, wallet: "ready" }
const OFFLINE: WalletState = {
  ...page,
  wallet: "failed",
  failure: { code: "unknown", detail: "Load failed", unreachable: true },
}
const BROKEN: WalletState = { ...page, wallet: "failed", failure: { code: "config.invalid" } }
const ASKED = asking(NOW - 4_000)
const step = (state: WalletState, at: NonNullable<WalletState["signIn"]>["step"], ago: number) => ({
  ...state,
  signIn: { step: at, since: NOW - ago },
})
const opened = (ago: number, balance?: true): WalletState => ({
  ...READY,
  account: {
    address: "0x1f",
    tag: "maya",
    openedAt: NOW - ago,
    ...(balance && { balance: { atomic: "0", decimals: 6, symbol: "USDC", complete: true } }),
  },
})
const NO_WALLET = {
  code: "account.unlockFailed",
  refusal: { name: "NoWalletForPasskeyError", message: "Try the passkey you signed up with." },
}
const NOT_UPGRADED = {
  code: "identity.unverified",
  notUpgraded: { webWallet: "https://zk.money" },
}

/** The fields each case pins: the rest are the selector's. */
const cases: [what: string, state: WalletState | undefined, signIn: SignIn, Partial<WayIn>][] = [
  [
    "a launch before the page posts",
    undefined,
    IDLE,
    { stage: "boot", boot: "running", passkey: "idle", account: "idle", balance: "idle" },
  ],
  [
    "a boot that cannot reach the network",
    OFFLINE,
    IDLE,
    { stage: "boot", boot: "offline", bootFailure: OFFLINE.failure },
  ],
  [
    "a boot that failed for another reason",
    BROKEN,
    IDLE,
    { boot: "retrying", bootFailure: BROKEN.failure },
  ],
  [
    "a ready wallet nobody asked to sign in",
    READY,
    IDLE,
    { stage: "passkey", boot: "done", passkey: "idle" },
  ],
  [
    "a passkey asked while the wallet boots",
    LOADING,
    ASKED,
    { stage: "passkey", boot: "running", passkey: "asking", elapsedMs: 4_000, slow: false },
  ],
  [
    "a passkey asked while the boot cannot reach the network",
    OFFLINE,
    ASKED,
    { stage: "passkey", boot: "offline", passkey: "asking" },
  ],
  [
    "a passkey that answered before the wallet booted",
    step(OFFLINE, "waiting", 2_000),
    ASKED,
    { stage: "boot", boot: "offline", passkey: "answered", account: "waiting", elapsedMs: 2_000 },
  ],
  [
    "finding the account",
    step(READY, "finding", 3_000),
    ASKED,
    { stage: "account", boot: "done", passkey: "answered", account: "finding", slow: false },
  ],
  [
    "finding the account on a slow network",
    step(READY, "finding", SLOW_FIND_MS + 9_000),
    ASKED,
    { stage: "account", account: "finding", elapsedMs: SLOW_FIND_MS + 9_000, slow: true },
  ],
  [
    "clearing another account while the wallet boots again",
    step(LOADING, "clearing", 1_000),
    ASKED,
    { stage: "account", boot: "done", account: "clearing" },
  ],
  [
    "asking for the @tag the passkey doesn't carry",
    { ...READY, signIn: { step: "needsTag", since: NOW - 1_000, wrongTag: "ada" } },
    ASKED,
    { stage: "account", account: "needsTag", wrongTag: "ada" },
  ],
  [
    "opening the account",
    step(READY, "opening", 1_000),
    ASKED,
    { stage: "account", account: "opening" },
  ],
  [
    "the first balance read",
    opened(5_000),
    ASKED,
    {
      stage: "balance",
      passkey: "answered",
      account: "done",
      balance: "reading",
      elapsedMs: 5_000,
      slow: false,
    },
  ],
  [
    "a long first sync",
    opened(LONG_SYNC_MS + 42_000),
    IDLE,
    { stage: "balance", balance: "reading", elapsedMs: LONG_SYNC_MS + 42_000, slow: true },
  ],
  ["a balance read", opened(90_000, true), IDLE, { stage: "done", balance: "done", slow: false }],
  [
    "a closed passkey sheet",
    READY,
    afterSignIn(undefined),
    { stage: "passkey", passkey: "closed" },
  ],
  [
    "a closed passkey sheet while the wallet boots",
    LOADING,
    afterSignIn(undefined),
    { stage: "boot", boot: "running", passkey: "closed" },
  ],
  [
    "another passkey that opens no wallet",
    READY,
    afterSignIn({ ok: false, failure: NO_WALLET }),
    { stage: "passkey", passkey: "idle", error: { kind: "noWallet", failure: NO_WALLET } },
  ],
]

for (const [what, state, signIn, expected] of cases) {
  test(`the way in: ${what}`, () => {
    const got = wayIn(state, signIn, NOW)
    const pinned = Object.fromEntries(
      Object.keys(expected).map((key) => [key, got[key as keyof WayIn]]),
    )
    assert.deepEqual(pinned, expected)
  })
}

test("a failed sign-in names why: no wallet, an account to upgrade, no passkey, no network, or anything else", () => {
  const kinds = [
    NO_WALLET,
    NOT_UPGRADED,
    { code: "passkey.none" },
    { code: "timeout", unreachable: true as const },
    { code: "wallet.notReady" },
  ].map((failure) => wayIn(READY, afterSignIn({ ok: false, failure }), NOW).error?.kind)
  assert.deepEqual(kinds, ["noWallet", "notUpgraded", "noPasskey", "offline", "failed"])
})

test("an account to upgrade carries the web wallet that upgrades it", () => {
  assert.deepEqual(wayIn(READY, afterSignIn({ ok: false, failure: NOT_UPGRADED }), NOW).error, {
    kind: "notUpgraded",
    webWallet: "https://zk.money",
    failure: NOT_UPGRADED,
  })
})

test("a sign-in that runs again, or an account that opened, drops the last one's error", () => {
  const failed = afterSignIn({ ok: false, failure: NO_WALLET })
  assert.equal(wayIn(READY, { ...ASKED, failure: NO_WALLET }, NOW).error, undefined)
  assert.equal(wayIn(opened(1_000), failed, NOW).error, undefined)
})

test("a clock behind the page's never gives a negative wait", () => {
  assert.equal(wayIn(step(READY, "finding", -500), ASKED, NOW).elapsedMs, 0)
})
