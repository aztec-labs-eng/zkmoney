import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { afterSignIn, asking, IDLE, type SignIn } from "../../../src/logic/signIn/signIn.ts"
import { LONG_SYNC_MS, SLOW_FIND_MS, wayIn } from "../../../src/logic/wayIn/wayIn.ts"
import {
  walletFirst,
  type KeptMissed,
  type WalletFirst,
} from "../../../src/logic/walletFirst/walletFirst.ts"
import type { WalletState } from "../../../src/logic/engineClient/engineClient.ts"

const NOW = 1_800_000_000_000
const TAG = "maya"
const page = {
  protocol: 33,
  build: "b",
  network: "staging",
  threads: true,
  prover: "native",
  prefs: { hideBalances: false, biometricUnlock: true },
} as const
const LOADING: WalletState = { ...page, wallet: "loading" }
const READY: WalletState = { ...page, wallet: "ready" }
const UNREACHABLE: EngineFailure = { code: "unknown", detail: "Load failed", unreachable: true }
const OFFLINE: WalletState = { ...page, wallet: "failed", failure: UNREACHABLE }
const BROKEN: WalletState = { ...page, wallet: "failed", failure: { code: "config.invalid" } }
const ASKED = asking(NOW - 4_000)
const CLOSED = afterSignIn(undefined)
const NO_WALLET: EngineFailure = {
  code: "account.unlockFailed",
  refusal: { name: "NoWalletForPasskeyError", message: "Try the passkey you signed up with." },
}
const NONE: EngineFailure = { code: "passkey.none" }
const NOT_UPGRADED: EngineFailure = {
  code: "identity.unverified",
  notUpgraded: { webWallet: "https://zk.money" },
}
const failed = (failure: EngineFailure): SignIn => afterSignIn({ ok: false, failure })
const step = (state: WalletState, at: NonNullable<WalletState["signIn"]>["step"], ago: number) => ({
  ...state,
  signIn: { step: at, since: NOW - ago },
})
const opened = (ago: number, balance?: true): WalletState => ({
  ...READY,
  account: {
    address: "0x1f",
    tag: TAG,
    openedAt: NOW - ago,
    ...(balance && { balance: { atomic: "0", decimals: 6, symbol: "USDC", complete: true } }),
  },
})

/** Wallet for a page state and the app's sign-in, with @maya remembered unless `remembered` is null. */
function show(
  state: WalletState | undefined,
  signIn: SignIn,
  {
    remembered = [{ tag: TAG }] as readonly { tag: string; registering?: true }[] | null,
    askingSoon = false,
    unlock = undefined as KeptMissed | undefined,
    guest = false,
  } = {},
): WalletFirst {
  return walletFirst(wayIn(state, signIn, NOW), remembered ?? [], askingSoon, unlock, guest)
}

const AVATAR = { kind: "avatar", tag: TAG } as const
const SHUT = { receive: false, send: false }

test("a returning launch draws Wallet with the remembered avatar and starts while the passkey is about to be asked", () => {
  for (const state of [undefined, LOADING]) {
    assert.deepEqual(show(state, IDLE, { askingSoon: true }), {
      mark: AVATAR,
      notice: { kind: "starting", confirmed: false },
      ...SHUT,
    })
  }
})

test("a boot that can't reach the network says so in the notice, and one that failed otherwise says why", () => {
  assert.deepEqual(show(OFFLINE, IDLE, { askingSoon: true }).notice, { kind: "offline" })
  assert.deepEqual(show(BROKEN, IDLE, { askingSoon: true }).notice, {
    kind: "retrying",
    failure: { code: "config.invalid" },
  })
})

test("the passkey sheet over Wallet waits in the notice, and says the wallet still starts until it has", () => {
  assert.deepEqual(show(LOADING, ASKED), {
    mark: AVATAR,
    notice: { kind: "passkey", starting: true },
    ...SHUT,
  })
  assert.deepEqual(show(READY, ASKED).notice, { kind: "passkey", starting: false })
  assert.deepEqual(show(OFFLINE, ASKED).notice, { kind: "offline" })
  assert.equal(show(LOADING, ASKED).sheet, undefined)
})

test("a returning person whom the app did not ask gets the Welcome back sheet", () => {
  assert.deepEqual(show(READY, IDLE), {
    mark: AVATAR,
    sheet: { kind: "welcomeBack", tag: TAG, closed: false },
    ...SHUT,
  })
})

test("a closed passkey sheet brings up Welcome back, and keeps a boot's trouble in the notice behind it", () => {
  assert.deepEqual(show(READY, CLOSED).sheet, { kind: "welcomeBack", tag: TAG, closed: true })
  assert.equal(show(READY, CLOSED).notice, undefined)
  assert.equal(show(LOADING, CLOSED).notice, undefined)
  assert.deepEqual(show(OFFLINE, CLOSED).notice, { kind: "offline" })
})

test("a boot fault the person can report shows on the sheet over its notice, below a sign-in's own failure", () => {
  const fault: EngineFailure = { code: "config.invalid", report: "r-1" }
  const faulted: WalletState = { ...page, wallet: "failed", failure: fault }
  assert.deepEqual(show(faulted, IDLE, { remembered: null }), {
    mark: { kind: "tile" },
    notice: { kind: "retrying", failure: fault },
    sheet: { kind: "firstRun", closed: false, failure: fault },
    ...SHUT,
  })
  assert.deepEqual(show(faulted, CLOSED).sheet, {
    kind: "welcomeBack",
    tag: TAG,
    closed: true,
    failure: fault,
  })
  assert.deepEqual(show(faulted, failed(UNREACHABLE)).sheet, {
    kind: "welcomeBack",
    tag: TAG,
    closed: false,
    failure: UNREACHABLE,
  })
  assert.deepEqual(show(BROKEN, IDLE).sheet, { kind: "welcomeBack", tag: TAG, closed: false })
})

test("a passkey that opens no wallet offers to try again, and the remembered account when there is one", () => {
  assert.deepEqual(show(READY, failed(NO_WALLET)).sheet, {
    kind: "noWallet",
    tag: TAG,
    failure: NO_WALLET,
  })
  assert.deepEqual(show(READY, failed(NO_WALLET), { remembered: null }).sheet, {
    kind: "noWallet",
    failure: NO_WALLET,
  })
})

test("an account still on the previous version sends the person to the web wallet to upgrade it", () => {
  const sheet = { kind: "notUpgraded", webWallet: "https://zk.money" }
  assert.deepEqual(show(READY, failed(NOT_UPGRADED)).sheet, sheet)
  assert.deepEqual(show(READY, failed(NOT_UPGRADED), { remembered: null }).sheet, sheet)
})

test("another failure shows on the sheet the person signs in from", () => {
  assert.deepEqual(show(READY, failed(UNREACHABLE)).sheet, {
    kind: "welcomeBack",
    tag: TAG,
    closed: false,
    failure: UNREACHABLE,
  })
  assert.deepEqual(show(READY, failed({ code: "wallet.notReady" }), { remembered: null }).sheet, {
    kind: "firstRun",
    closed: false,
    failure: { code: "wallet.notReady" },
  })
})

test("finding the account fills the notice in place, with the elapsed time once the network is slow", () => {
  assert.deepEqual(show(step(READY, "finding", 3_000), IDLE), {
    mark: AVATAR,
    notice: { kind: "finding", elapsedMs: 3_000, slow: false },
    ...SHUT,
  })
  assert.deepEqual(show(step(READY, "finding", 24_000), ASKED).notice, {
    kind: "finding",
    elapsedMs: 24_000,
    slow: true,
  })
  assert.ok(24_000 >= SLOW_FIND_MS)
})

test("clearing another account and opening this one each have their notice", () => {
  assert.deepEqual(show(step(READY, "clearing", 1_000), ASKED).notice, { kind: "clearing" })
  assert.deepEqual(show(step(READY, "opening", 1_000), ASKED).notice, { kind: "opening" })
})

test("a passkey that carries no @tag asks for it on a sheet, which keeps the tag the page refused", () => {
  const asks = step(READY, "needsTag", 2_000)
  assert.deepEqual(show(asks, ASKED, { remembered: null }), {
    mark: { kind: "tile" },
    sheet: { kind: "needsTag" },
    ...SHUT,
  })
  const refused = { ...asks, signIn: { ...asks.signIn, wrongTag: "ada" } }
  assert.deepEqual(show(refused, ASKED), {
    mark: AVATAR,
    sheet: { kind: "needsTag", wrongTag: "ada" },
    ...SHUT,
  })
})

test("a sign-in the app answers with the remembered @tag shows the account opening, with no sheet", () => {
  assert.deepEqual(show(step(READY, "needsTag", 2_000), ASKED, { askingSoon: true }), {
    mark: AVATAR,
    notice: { kind: "opening" },
    ...SHUT,
  })
})

test("a passkey that answered before the boot ended says so while the wallet starts", () => {
  assert.deepEqual(show(step(LOADING, "waiting", 2_000), ASKED).notice, {
    kind: "starting",
    confirmed: true,
  })
  assert.deepEqual(show(step(OFFLINE, "waiting", 2_000), ASKED).notice, { kind: "offline" })
})

test("an account the phone kept opens with no word of a passkey, and no sheet offers one", () => {
  const kept = (state: WalletState, at: "waiting" | "clearing" | "opening") => {
    const stepped = step(state, at, 1_000)
    return { ...stepped, signIn: { ...stepped.signIn, kept: true as const } }
  }
  assert.deepEqual(show(kept(LOADING, "waiting"), IDLE).notice, {
    kind: "starting",
    confirmed: false,
  })
  assert.deepEqual(show(kept(READY, "clearing"), IDLE).notice, { kind: "clearing", kept: true })
  assert.deepEqual(show(kept(READY, "opening"), IDLE), {
    mark: AVATAR,
    ...SHUT,
    notice: { kind: "opening", kept: true },
  })
  // Before the phone hands the key over, the app holds the sheet back as for an early ask.
  assert.deepEqual(show(READY, IDLE, { askingSoon: true }).notice, {
    kind: "starting",
    confirmed: false,
  })
})

test("Welcome back tells why Face ID didn't open the account the phone kept, and a first run never does", () => {
  const closed = { kind: "cancelled", method: "faceID" } as const
  assert.deepEqual(show(READY, IDLE, { unlock: closed }).sheet, {
    kind: "welcomeBack",
    tag: TAG,
    closed: false,
    unlock: closed,
  })
  const changed = { kind: "invalidated", method: "biometrics" } as const
  assert.deepEqual(show(READY, CLOSED, { unlock: changed }).sheet, {
    kind: "welcomeBack",
    tag: TAG,
    closed: true,
    unlock: changed,
  })
  assert.deepEqual(show(READY, IDLE, { remembered: null, unlock: closed }).sheet, {
    kind: "firstRun",
    closed: false,
  })
  // While Face ID is up, as while a passkey is about to be asked, no sheet shows.
  assert.equal(show(READY, IDLE, { askingSoon: true, unlock: closed }).sheet, undefined)
})

test("Receive opens with the account while the sync runs, Send waits, and a long first sync shows its time", () => {
  assert.deepEqual(show(opened(5_000), IDLE), {
    mark: AVATAR,
    notice: { kind: "syncing" },
    receive: true,
    send: false,
  })
  assert.deepEqual(show(opened(72_000), IDLE).notice, { kind: "syncing", elapsedMs: 72_000 })
  assert.ok(72_000 >= LONG_SYNC_MS)
})

test("once the balance is read, Wallet is whole: no notice, no sheet, both actions", () => {
  assert.deepEqual(show(opened(5_000, true), IDLE), { mark: AVATAR, receive: true, send: true })
})

test("a first run marks the skeleton with the brand tile and offers Log in and Create an account", () => {
  for (const state of [undefined, LOADING, READY]) {
    assert.deepEqual(show(state, IDLE, { remembered: null }), {
      mark: { kind: "tile" },
      sheet: { kind: "firstRun", closed: false },
      ...SHUT,
    })
  }
  assert.deepEqual(show(READY, CLOSED, { remembered: null }).sheet, {
    kind: "firstRun",
    closed: true,
  })
})

test("a first run whose sheet the person closed is a guest's Wallet: no sheet, and Receive signs up", () => {
  for (const state of [undefined, LOADING, READY]) {
    assert.deepEqual(show(state, IDLE, { remembered: null, guest: true }), {
      mark: { kind: "tile" },
      receive: true,
      send: false,
      guest: true,
    })
  }
})

test("a guest's sign-in that closed its passkey sheet or failed brings the first-run sheet back", () => {
  assert.deepEqual(show(READY, CLOSED, { remembered: null, guest: true }).sheet, {
    kind: "firstRun",
    closed: true,
  })
  assert.equal(show(READY, CLOSED, { remembered: null, guest: true }).guest, undefined)
})

test("a remembered account is never a guest's", () => {
  assert.equal(show(READY, IDLE, { guest: true }).sheet?.kind, "welcomeBack")
})

test("a first run on a phone with no zk.money passkey gets its own page", () => {
  assert.deepEqual(show(READY, failed(NONE), { remembered: null }).sheet, { kind: "noPasskey" })
})

test("the remembered account's passkey missing from the phone stays on Welcome back, with the reason", () => {
  assert.deepEqual(show(READY, failed(NONE)).sheet, {
    kind: "welcomeBack",
    tag: TAG,
    closed: false,
    failure: NONE,
  })
})

test("the way in lists the accounts the phone remembers, the last used first", () => {
  const remembered = [{ tag: TAG }, { tag: "leo" }, { tag: "ada" }]
  assert.deepEqual(show(READY, IDLE, { remembered }), {
    mark: AVATAR,
    ...SHUT,
    sheet: { kind: "accounts", tags: [TAG, "leo", "ada"], closed: false },
  })
  const closed: KeptMissed = { kind: "cancelled", method: "faceID" }
  assert.deepEqual(show(READY, IDLE, { remembered, unlock: closed }).sheet, {
    kind: "accounts",
    tags: [TAG, "leo", "ada"],
    closed: false,
    unlock: closed,
  })
})

test("one account to offer gets Welcome back, not a list of one", () => {
  assert.deepEqual(show(READY, IDLE, { remembered: [{ tag: TAG }] }).sheet, {
    kind: "welcomeBack",
    tag: TAG,
    closed: false,
  })
  // A new account whose @tag still registers is never listed, so the one left is offered alone.
  const otter = { tag: "brave-otter-42", registering: true } as const
  assert.deepEqual(show(READY, IDLE, { remembered: [{ tag: TAG }, otter] }).sheet, {
    kind: "welcomeBack",
    tag: TAG,
    closed: false,
  })
})

test("a new account whose @tag still registers is offered alone, and never listed", () => {
  const otter = { tag: "brave-otter-42", registering: true } as const
  assert.deepEqual(show(READY, IDLE, { remembered: [otter, { tag: TAG }] }), {
    mark: { kind: "avatar", tag: otter.tag },
    ...SHUT,
    sheet: { kind: "welcomeBack", tag: otter.tag, registering: true, closed: false },
  })
  const changed: KeptMissed = { kind: "invalidated", method: "faceID" }
  assert.deepEqual(show(READY, CLOSED, { remembered: [otter], unlock: changed }).sheet, {
    kind: "welcomeBack",
    tag: otter.tag,
    registering: true,
    closed: true,
    unlock: changed,
  })
  // Only the last used account can be one: it is the one this phone's data holds.
  assert.deepEqual(show(READY, IDLE, { remembered: [{ tag: TAG }, otter, { tag: "leo" }] }).sheet, {
    kind: "accounts",
    tags: [TAG, "leo"],
    closed: false,
  })
})
