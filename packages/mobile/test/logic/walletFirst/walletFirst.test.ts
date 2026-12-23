import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { afterSignIn, asking, IDLE, type SignIn } from "../../../src/logic/signIn/signIn.ts"
import {
  afterSignUp,
  OFFERED,
  reach,
  trying,
  type SignUp,
} from "../../../src/logic/signUp/signUp.ts"
import { LONG_SYNC_MS, SLOW_FIND_MS, wayIn } from "../../../src/logic/wayIn/wayIn.ts"
import {
  askingOf,
  walletFirst,
  type KeptMissed,
  type WalletFirst,
} from "../../../src/logic/walletFirst/walletFirst.ts"
import {
  PROTOCOL,
  type UnlockMethod,
  type WalletState,
} from "../../../src/logic/engineClient/engineClient.ts"

const NOW = 1_800_000_000_000
const TAG = "maya"
const page = {
  protocol: PROTOCOL,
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
/** A sign-in that asked for any passkey, and one that asked for @maya's. */
const ASKED = asking(NOW - 4_000)
const ASKED_MAYA = asking(NOW - 4_000, "id-maya")
const CLOSED = afterSignIn(undefined)
const NO_WALLET: EngineFailure = {
  code: "passkey.noWallet",
  refusal: { name: "passkey.noWallet", message: "Try the passkey you signed up with." },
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

/**
 * What the app shows for a page state and the app's sign-in, with @maya remembered unless
 * `remembered` is null. Each remembered account's passkey is `id-<tag>`.
 */
function show(
  state: WalletState | undefined,
  signIn: SignIn,
  {
    remembered = [{ tag: TAG }] as readonly { tag: string; registering?: true }[] | null,
    askingSoon = false,
    unlocking = undefined as UnlockMethod["kind"] | undefined,
    answering = false,
    unlock = undefined as KeptMissed | undefined,
    signUp = undefined as SignUp | undefined,
    elsewhere = false,
  } = {},
): WalletFirst {
  const accounts = (remembered ?? []).map((one) => ({ ...one, credentialId: `id-${one.tag}` }))
  return walletFirst(wayIn(state, signIn, NOW), accounts, {
    posted: !!state,
    asking: askingOf(signIn, signUp, accounts, unlocking, askingSoon),
    answering,
    unlock,
    signUp,
    elsewhere,
  })
}

const AVATAR = { kind: "avatar", tag: TAG } as const
const SHUT = { receive: false, send: false }
const BACK = { kind: "welcomeBack", tag: TAG, ready: true, closed: false } as const
const FIRST = { kind: "firstRun", ready: true, closed: false } as const

test("a returning launch greets the remembered account, its Log in spinning while its passkey is about to be asked", () => {
  for (const state of [undefined, LOADING]) {
    assert.deepEqual(show(state, IDLE, { askingSoon: true }), {
      mark: AVATAR,
      ...SHUT,
      welcome: { ...BACK, asking: { kind: "account", tag: TAG } },
    })
  }
})

test("a first run's welcome offers nothing until the page names its network", () => {
  assert.deepEqual(show(undefined, IDLE, { remembered: null }), {
    mark: { kind: "tile" },
    ...SHUT,
    welcome: { ...FIRST, ready: false },
  })
  for (const state of [LOADING, READY]) {
    assert.deepEqual(show(state, IDLE, { remembered: null }).welcome, FIRST)
  }
})

test("the welcome tells a boot in trouble under its buttons, with a fault's own words", () => {
  assert.deepEqual(show(OFFLINE, IDLE).welcome?.trouble, { kind: "offline" })
  assert.deepEqual(show(OFFLINE, CLOSED).welcome?.trouble, { kind: "offline" })
  const fault: EngineFailure = { code: "config.invalid", report: "r-1" }
  const faulted: WalletState = { ...page, wallet: "failed", failure: fault }
  assert.deepEqual(show(faulted, IDLE, { remembered: null }).welcome, {
    ...FIRST,
    trouble: { kind: "retrying", failure: fault },
  })
  assert.deepEqual(show(BROKEN, failed(UNREACHABLE)).welcome, {
    ...BACK,
    failure: UNREACHABLE,
    trouble: { kind: "retrying", failure: { code: "config.invalid" } },
  })
  assert.equal(show(READY, IDLE).welcome?.trouble, undefined)
  assert.equal(show(LOADING, IDLE).welcome?.trouble, undefined)
})

test("the welcome holds while the passkey sheet is up, and the button that asked spins", () => {
  for (const state of [LOADING, READY, OFFLINE]) {
    const { notice, sheet, welcome } = show(state, ASKED_MAYA)
    assert.equal(notice, undefined)
    assert.equal(sheet, undefined)
    assert.deepEqual(welcome?.asking, { kind: "account", tag: TAG })
  }
  assert.deepEqual(show(READY, ASKED).welcome?.asking, { kind: "anyPasskey" })
  assert.deepEqual(show(READY, ASKED, { remembered: null }).welcome, {
    ...FIRST,
    asking: { kind: "anyPasskey" },
  })
})

test("a returning person whom the app did not ask gets Welcome back, which says when the passkey sheet closed", () => {
  assert.deepEqual(show(READY, IDLE), { mark: AVATAR, ...SHUT, welcome: BACK })
  assert.deepEqual(show(READY, CLOSED).welcome, { ...BACK, closed: true })
  assert.deepEqual(show(READY, CLOSED, { remembered: null }).welcome, { ...FIRST, closed: true })
})

test("a sign-in's failure shows under the welcome's buttons, unless a sheet rises over it to say it", () => {
  assert.deepEqual(show(READY, failed(UNREACHABLE)).welcome, { ...BACK, failure: UNREACHABLE })
  assert.deepEqual(show(READY, failed({ code: "wallet.notReady" }), { remembered: null }).welcome, {
    ...FIRST,
    failure: { code: "wallet.notReady" },
  })
  // The remembered account's passkey missing from the phone stays on Welcome back, with the reason.
  assert.deepEqual(show(READY, failed(NONE)).welcome, { ...BACK, failure: NONE })
  const sheets: [SignIn, readonly { tag: string }[] | null, WalletFirst["sheet"]][] = [
    [failed(NO_WALLET), [{ tag: TAG }], { kind: "noWallet", tag: TAG, failure: NO_WALLET }],
    [failed(NO_WALLET), null, { kind: "noWallet", failure: NO_WALLET }],
    [failed(NOT_UPGRADED), null, { kind: "notUpgraded", webWallet: "https://zk.money" }],
    [failed(NOT_UPGRADED), [{ tag: TAG }], { kind: "notUpgraded", webWallet: "https://zk.money" }],
    [failed(NONE), null, { kind: "noPasskey" }],
  ]
  for (const [signIn, remembered, sheet] of sheets) {
    const shown = show(READY, signIn, { remembered })
    assert.deepEqual(shown.sheet, sheet)
    assert.equal(shown.welcome?.failure, undefined, sheet?.kind)
    assert.equal(shown.welcome?.kind, remembered ? "welcomeBack" : "firstRun")
  }
})

test("once the passkey answered, the shell draws, and finding the account fills its notice in place", () => {
  assert.deepEqual(show(step(READY, "finding", 3_000), ASKED), {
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

test("a passkey that carries no @tag asks for it on a sheet over the welcome, which keeps the tag the page refused", () => {
  const asks = step(READY, "needsTag", 2_000)
  assert.deepEqual(show(asks, ASKED, { remembered: null }), {
    mark: { kind: "tile" },
    sheet: { kind: "needsTag" },
    ...SHUT,
    welcome: { ...FIRST, asking: { kind: "anyPasskey" } },
  })
  const refused = { ...asks, signIn: { ...asks.signIn, wrongTag: "ada" } }
  assert.deepEqual(show(refused, ASKED_MAYA), {
    mark: AVATAR,
    sheet: { kind: "needsTag", wrongTag: "ada" },
    ...SHUT,
    welcome: { ...BACK, asking: { kind: "account", tag: TAG } },
  })
})

test("a sign-in the app answers with the remembered @tag shows the account opening, with no sheet", () => {
  assert.deepEqual(show(step(READY, "needsTag", 2_000), ASKED_MAYA, { answering: true }), {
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

test("the account the phone kept spins Unlock on the welcome, then opens the shell with no word of a passkey", () => {
  assert.deepEqual(show(READY, IDLE, { unlocking: "faceID" }).welcome, {
    ...BACK,
    asking: { kind: "unlock", method: "faceID" },
  })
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
})

test("Welcome back tells why Face ID didn't open the account the phone kept, and a first run never does", () => {
  const closed = { kind: "cancelled", method: "faceID" } as const
  assert.deepEqual(show(READY, IDLE, { unlock: closed }).welcome, { ...BACK, unlock: closed })
  const changed = { kind: "invalidated", method: "biometrics" } as const
  assert.deepEqual(show(READY, CLOSED, { unlock: changed }).welcome, {
    ...BACK,
    closed: true,
    unlock: changed,
  })
  assert.deepEqual(show(READY, IDLE, { remembered: null, unlock: closed }).welcome, FIRST)
})

test("a sign-up spins Create an account until the phone saved its passkey, then Wallet says the account is being created", () => {
  const asked = trying(OFFERED)
  for (const before of [asked, reach(asked, "drawing"), reach(asked, "creating")]) {
    assert.deepEqual(show(READY, IDLE, { remembered: null, signUp: before }).welcome, {
      ...FIRST,
      asking: { kind: "signUp" },
    })
  }
  const saved = ["choosing", "adding", "opening", "claiming"] as const
  for (const step of saved) {
    const reached = reach(asked, step)
    assert.deepEqual(show(READY, IDLE, { remembered: null, signUp: reached }), {
      mark: { kind: "tile" },
      notice: { kind: "creating" },
      ...SHUT,
    })
  }
  // A try that goes on from a saved passkey asks for none, so it goes straight to Wallet.
  const again = trying(afterSignUp(reach(asked, "opening"), UNREACHABLE))
  assert.deepEqual(show(READY, IDLE, { remembered: null, signUp: again }).notice, {
    kind: "creating",
  })
})

test("a sign-up that ended without an account says why under the welcome's buttons", () => {
  const creating = reach(trying(OFFERED), "creating")
  assert.deepEqual(
    show(READY, IDLE, { remembered: null, signUp: afterSignUp(creating, { code: "aborted" }) })
      .welcome,
    { ...FIRST, closed: true },
  )
  assert.deepEqual(
    show(READY, IDLE, { remembered: null, signUp: afterSignUp(creating, UNREACHABLE) }).welcome,
    { ...FIRST, signUp: { kind: "failed", failure: UNREACHABLE } },
  )
  const opening = reach(creating, "opening")
  assert.deepEqual(
    show(READY, IDLE, { remembered: null, signUp: afterSignUp(opening, UNREACHABLE) }).welcome,
    { ...FIRST, signUp: { kind: "saved", failure: UNREACHABLE } },
  )
})

test("a sign-up that failed once the page opened its account leaves only Create an account to go on", () => {
  const claiming = afterSignUp(reach(trying(OFFERED), "claiming"), UNREACHABLE)
  const remembered = [{ tag: TAG }, { tag: "leo" }]
  assert.deepEqual(show(READY, IDLE, { remembered, signUp: claiming }).welcome, {
    ...FIRST,
    held: true,
    signUp: { kind: "saved", failure: UNREACHABLE },
  })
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

test("once the balance is read, Wallet is whole: no welcome, notice or sheet, and both actions", () => {
  assert.deepEqual(show(opened(5_000, true), IDLE), { mark: AVATAR, receive: true, send: true })
})

test("the welcome lists the accounts the phone remembers, the last used first, and spins the one asked for", () => {
  const remembered = [{ tag: TAG }, { tag: "leo" }, { tag: "ada" }]
  const accounts = { kind: "accounts", tags: [TAG, "leo", "ada"], ready: true, closed: false }
  assert.deepEqual(show(READY, IDLE, { remembered }), { mark: AVATAR, ...SHUT, welcome: accounts })
  const closed: KeptMissed = { kind: "cancelled", method: "faceID" }
  assert.deepEqual(show(READY, IDLE, { remembered, unlock: closed }).welcome, {
    ...accounts,
    unlock: closed,
  })
  assert.deepEqual(show(READY, asking(NOW, "id-leo"), { remembered }).welcome?.asking, {
    kind: "account",
    tag: "leo",
  })
})

test("one account to offer gets Welcome back, not a list of one, until the person chooses another", () => {
  assert.deepEqual(show(READY, IDLE).welcome, BACK)
  // A new account whose @tag still registers is never listed, so the one left is offered alone.
  const otter = { tag: "brave-otter-42", registering: true } as const
  assert.deepEqual(show(READY, IDLE, { remembered: [{ tag: TAG }, otter] }).welcome, BACK)
  assert.deepEqual(show(READY, CLOSED, { elsewhere: true }).welcome, {
    ...FIRST,
    back: true,
    closed: true,
  })
  // Another account is the list's own Use another account.
  const remembered = [{ tag: TAG }, { tag: "leo" }]
  assert.equal(show(READY, IDLE, { remembered, elsewhere: true }).welcome?.kind, "accounts")
})

test("a new account whose @tag still registers is offered alone, and never listed", () => {
  const otter = { tag: "brave-otter-42", registering: true } as const
  assert.deepEqual(show(READY, IDLE, { remembered: [otter, { tag: TAG }] }), {
    mark: { kind: "avatar", tag: otter.tag },
    ...SHUT,
    welcome: { ...BACK, tag: otter.tag, registering: true },
  })
  const changed: KeptMissed = { kind: "invalidated", method: "faceID" }
  assert.deepEqual(show(READY, CLOSED, { remembered: [otter], unlock: changed }).welcome, {
    ...BACK,
    tag: otter.tag,
    registering: true,
    closed: true,
    unlock: changed,
  })
  // Only the last used account can be one: it is the one this phone's data holds.
  const remembered = [{ tag: TAG }, otter, { tag: "leo" }]
  assert.deepEqual(show(READY, IDLE, { remembered }).welcome?.kind, "accounts")
  assert.deepEqual(show(READY, IDLE, { remembered }).welcome, {
    kind: "accounts",
    tags: [TAG, "leo"],
    ready: true,
    closed: false,
  })
})

test("the welcome's button spins for the sign-up first, then the passkey asked, then Face ID, then the launch's own ask", () => {
  const remembered = [
    {
      tag: TAG,
      credentialId: "id-maya",
      passkeys: [{ credentialId: "id-maya" }, { credentialId: "id-backup", backup: true as const }],
    },
  ]
  const cases: [Parameters<typeof askingOf>, ReturnType<typeof askingOf>][] = [
    [[IDLE, trying(OFFERED), remembered, "faceID", true], { kind: "signUp" }],
    [[ASKED_MAYA, OFFERED, remembered, "faceID", true], { kind: "account", tag: TAG }],
    // The account's backup passkey, asked alone, spins the same account.
    [
      [asking(NOW, "id-backup"), undefined, remembered, undefined, false],
      { kind: "account", tag: TAG },
    ],
    // The account's phone key, picked in Log in's sheet, spins the same account.
    [
      [{ ...ASKED_MAYA, phoneKey: true }, undefined, remembered, undefined, true],
      { kind: "account", tag: TAG },
    ],
    [[ASKED, undefined, remembered, undefined, true], { kind: "anyPasskey" }],
    // A passkey the phone no longer remembers is any passkey's.
    [[asking(NOW, "id-gone"), undefined, remembered, undefined, false], { kind: "anyPasskey" }],
    [[IDLE, undefined, remembered, "touchID", true], { kind: "unlock", method: "touchID" }],
    [[IDLE, undefined, remembered, undefined, true], { kind: "account", tag: TAG }],
    [[IDLE, undefined, [], undefined, true], undefined],
    [[IDLE, OFFERED, remembered, undefined, false], undefined],
  ]
  for (const [args, expected] of cases) assert.deepEqual(askingOf(...args), expected)
})
