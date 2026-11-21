import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineFailure, EngineState } from "@obsidion/mobile-engine/protocol"
import { afterSignIn, asking, IDLE, type SignIn } from "../signIn/signIn.ts"
import { LONG_SYNC_MS, SLOW_FIND_MS, wayIn } from "../wayIn/wayIn.ts"
import {
  checklist,
  type ChecklistInput,
  type ChecklistPage,
  type ChecklistStep,
} from "./checklist.ts"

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
const UNREACHABLE = { code: "unknown", detail: "Load failed", unreachable: true } as const
const OFFLINE: EngineState = { ...page, wallet: "failed", failure: UNREACHABLE }
const BROKEN: EngineState = { ...page, wallet: "failed", failure: { code: "config.invalid" } }
const ASKED = asking(NOW - 2_000)
const step = (state: EngineState, at: NonNullable<EngineState["signIn"]>["step"], ago: number) => ({
  ...state,
  signIn: { step: at, since: NOW - ago },
})
const opened = (ago: number): EngineState => ({
  ...READY,
  account: { address: "0x1f", tag: "maya", openedAt: NOW - ago },
})
const NO_WALLET = {
  code: "account.unlockFailed",
  refusal: { name: "NoWalletForPasskeyError", message: "Try the passkey you signed up with." },
}
const failed = (failure: EngineFailure) => afterSignIn({ ok: false, failure })

/** The page for an engine state and the app's sign-in, on a phone that remembers @maya. */
function pageFor(
  state: EngineState | undefined,
  signIn: SignIn,
  input: Partial<Omit<ChecklistInput, "way">> = {},
): ChecklistPage {
  return checklist({
    way: wayIn(state, signIn, NOW),
    remembered: "maya",
    early: false,
    signingInAs: signIn.busy ? "maya" : undefined,
    cleared: false,
    ...input,
  })
}

/** The steps' states in order, with a step's note where it has one: "find:warn:slow". */
const marks = (got: ChecklistPage) =>
  got.kind === "steps"
    ? got.steps.map(({ name, state, note }: ChecklistStep) =>
        [name, state, note].filter(Boolean).join(":"),
      )
    : []

const RETURNING_OPTIONS = ["remembered", "another", "create"]

test("boot, about a second in: the wallet starts, and the remembered passkey is asked next", () => {
  const got = pageFor(undefined, IDLE, { early: true })
  assert.equal(got.kind, "steps")
  assert.deepEqual(marks(got), ["start:now", "passkey:next", "find:next", "open:next", "read:next"])
  assert.deepEqual(
    { tag: got.tag, lead: got.kind === "steps" && got.lead },
    { tag: "maya", lead: "starting" },
  )
})

test("passkey sheet up: the boot and the passkey run at once", () => {
  const got = pageFor(LOADING, ASKED)
  assert.deepEqual(marks(got), ["start:now", "passkey:now", "find:next", "open:next", "read:next"])
  assert.equal(got.kind === "steps" && got.lead, "confirmWhileStarting")
  assert.equal(got.tag, "maya")
})

test("a passkey asked after the wallet started asks only for it", () => {
  const got = pageFor(READY, ASKED)
  assert.deepEqual(marks(got).slice(0, 2), ["start:done", "passkey:now"])
  assert.equal(got.kind === "steps" && got.lead, "confirm")
})

test("network down after the passkey answered: the passkey is confirmed under the held-up boot", () => {
  const got = pageFor(step(OFFLINE, "waiting", 3_000), ASKED)
  assert.deepEqual(marks(got), [
    "start:warn:offline",
    "passkey:done",
    "find:next",
    "open:next",
    "read:next",
  ])
  assert.equal(got.kind === "steps" && got.lead, "offline")
})

test("network down while the passkey is asked", () => {
  const got = pageFor(OFFLINE, ASKED)
  assert.deepEqual(marks(got).slice(0, 2), ["start:warn:offline", "passkey:now"])
})

test("a boot that tries again after another failure names it on its row", () => {
  const got = pageFor(BROKEN, ASKED)
  assert.deepEqual(marks(got).slice(0, 2), ["start:warn:retrying", "passkey:now"])
  assert.deepEqual(got.kind === "steps" && [got.lead, got.bootFailure], ["slow", BROKEN.failure])
})

test("the returning sign-in page offers the remembered account, another passkey and sign-up", () => {
  assert.deepEqual(pageFor(READY, IDLE), {
    kind: "options",
    tag: "maya",
    options: RETURNING_OPTIONS,
  })
})

test("a build that can't ask early offers the ways in while the wallet starts", () => {
  assert.equal(pageFor(LOADING, IDLE, { early: false }).kind, "options")
})

test("passkey sheet closed: the returning page says so, and offers it again", () => {
  assert.deepEqual(pageFor(READY, afterSignIn(undefined), { signingInAs: "maya" }), {
    kind: "options",
    tag: "maya",
    options: RETURNING_OPTIONS,
    closed: "remembered",
  })
  assert.equal(pageFor(LOADING, afterSignIn(undefined)).kind, "options")
})

test("another passkey's sheet closed: trying again asks for any passkey, not the remembered one", () => {
  const got = pageFor(READY, afterSignIn(undefined), { signingInAs: undefined })
  assert.equal(got.kind === "options" && got.closed, "any")
})

test("the ways in say the boot is held up while the page tries again", () => {
  const boot = (state: EngineState, input: Partial<ChecklistInput> = {}) => {
    const got = pageFor(state, IDLE, input)
    return got.kind === "options" ? got.boot : "steps"
  }
  assert.deepEqual(
    [
      boot(OFFLINE),
      boot(BROKEN),
      boot(OFFLINE, { remembered: undefined }),
      boot(LOADING),
      boot(READY),
    ],
    ["offline", "retrying", "offline", undefined, undefined],
  )
})

test("another passkey that opens no wallet: the returning page names it, @maya stays", () => {
  assert.deepEqual(pageFor(READY, failed(NO_WALLET)), {
    kind: "options",
    tag: "maya",
    notice: { kind: "noWallet", failure: NO_WALLET },
    options: RETURNING_OPTIONS,
  })
})

test("a sign-in the network failed, or that failed otherwise, says why above the options", () => {
  const offline = pageFor(READY, failed({ code: "unknown", unreachable: true }))
  const other = pageFor(READY, failed({ code: "wallet.notReady" }))
  assert.deepEqual(
    [offline, other].map((got) => got.kind === "options" && got.notice?.kind),
    ["offline", "failed"],
  )
})

test("finding the account on a slow network, 24 s in: the row is held up with its time", () => {
  const got = pageFor(step(READY, "finding", 24_000), IDLE)
  assert.ok(24_000 >= SLOW_FIND_MS)
  assert.deepEqual(marks(got), [
    "start:done",
    "passkey:done",
    "find:warn:slow",
    "open:next",
    "read:next",
  ])
  assert.deepEqual(got.kind === "steps" && [got.lead, got.steps[2]?.elapsedMs], ["slow", 24_000])
})

test("finding the account on a usual network shows no time", () => {
  const got = pageFor(step(READY, "finding", 3_000), ASKED)
  assert.deepEqual(got.kind === "steps" && got.steps[2], { name: "find", state: "now" })
  assert.equal(got.kind === "steps" && got.lead, "starting")
})

test("opening the wallet: the account is found, and its @tag greets", () => {
  const got = pageFor(step(READY, "opening", 1_000), ASKED)
  assert.deepEqual(marks(got), ["start:done", "passkey:done", "find:done", "open:now", "read:next"])
  assert.equal(got.tag, "maya")
})

test("a phone that holds another account adds a step that clears it, and keeps it once done", () => {
  assert.deepEqual(marks(pageFor(step(LOADING, "clearing", 1_000), ASKED)), [
    "start:done",
    "passkey:done",
    "find:done",
    "clear:now",
    "open:next",
    "read:next",
  ])
  assert.deepEqual(marks(pageFor(step(READY, "opening", 1_000), ASKED, { cleared: true })), [
    "start:done",
    "passkey:done",
    "find:done",
    "clear:done",
    "open:now",
    "read:next",
  ])
})

test("first sync, 1:12 in: the read runs long, with its time, and asks to keep the app open", () => {
  const got = pageFor(opened(72_000), IDLE, { opened: "maya" })
  assert.ok(72_000 >= LONG_SYNC_MS)
  assert.deepEqual(marks(got), [
    "start:done",
    "passkey:done",
    "find:done",
    "open:done",
    "read:now:longSync",
  ])
  assert.deepEqual(got.kind === "steps" && [got.lead, got.keepOpen, got.steps[4]?.elapsedMs], [
    "almost",
    true,
    72_000,
  ])
})

test("a first balance read that is not long yet asks nothing more", () => {
  const got = pageFor(opened(5_000), IDLE, { opened: "maya" })
  assert.deepEqual(got.kind === "steps" && [got.lead, got.keepOpen], ["starting", false])
})

test("another passkey greets nobody until its account opens", () => {
  const asked = (state: EngineState) => pageFor(state, ASKED, { signingInAs: undefined })
  assert.equal(asked(step(READY, "finding", 1_000)).tag, undefined)
  assert.equal(pageFor(opened(1_000), IDLE, { opened: "theo" }).tag, "theo")
})

test("first run, no remembered tag: the landing offers Log in and sign-up, even while it starts", () => {
  const first = { remembered: undefined }
  const want = { kind: "options", options: ["logIn", "create"] }
  assert.deepEqual(pageFor(LOADING, IDLE, first), want)
  assert.deepEqual(pageFor(READY, IDLE, first), want)
})

test("first run, no passkey on this phone: another device's, or sign-up", () => {
  const none = { code: "passkey.none" }
  assert.deepEqual(pageFor(READY, failed(none), { remembered: undefined }), {
    kind: "options",
    notice: { kind: "noPasskey", failure: none },
    options: ["otherDevice", "create"],
  })
})

test("no passkey on this phone for the remembered account: @maya stays, another device's or sign-up", () => {
  const none = { code: "passkey.none" }
  assert.deepEqual(pageFor(READY, failed(none)), {
    kind: "options",
    tag: "maya",
    notice: { kind: "noPasskey", failure: none },
    options: ["otherDevice", "create"],
  })
})

test("a first-run sign-in lists its steps with nobody to greet", () => {
  const got = pageFor(LOADING, ASKED, { remembered: undefined, signingInAs: undefined })
  assert.deepEqual(marks(got).slice(0, 2), ["start:now", "passkey:now"])
  assert.equal(got.tag, undefined)
})

test("after a sign-out that left data behind, the page says so until a sign-in fails", () => {
  const stayed = { code: "storage.failed" }
  const got = pageFor(READY, IDLE, { dataStayed: stayed })
  assert.deepEqual(got.kind === "options" && got.notice, { kind: "dataStayed", failure: stayed })
  const refused = pageFor(READY, failed(NO_WALLET), { dataStayed: stayed })
  assert.equal(refused.kind === "options" && refused.notice?.kind, "noWallet")
})
