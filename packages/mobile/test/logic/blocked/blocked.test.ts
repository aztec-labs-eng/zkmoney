import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import {
  blockedFor,
  FIRST_LAUNCH,
  missedAt,
  tookAt,
  troubleAfter,
  type BootTrouble,
  type Launch,
} from "../../../src/logic/blocked/blocked.ts"
import { PROTOCOL, type WalletState } from "../../../src/logic/engineClient/engineClient.ts"
import { IDLE } from "../../../src/logic/signIn/signIn.ts"
import { wayIn } from "../../../src/logic/wayIn/wayIn.ts"

const NOW = 1_800_000_000_000
const page = {
  protocol: PROTOCOL,
  build: "b",
  network: "staging",
  threads: true,
  prover: "native",
} as const
const LOADING: WalletState = { ...page, wallet: "loading" }
const READY: WalletState = { ...page, wallet: "ready" }
const UNREACHABLE: EngineFailure = { code: "unknown", unreachable: true }
const FAULT: EngineFailure = { code: "config.invalid", report: "r-1" }
const OFFLINE: WalletState = { ...page, wallet: "failed", failure: UNREACHABLE }
const BROKEN: WalletState = { ...page, wallet: "failed", failure: FAULT }
const OPEN: WalletState = { ...LOADING, account: { address: "0x1f", tag: "maya" } }
const WEBVIEW = { name: "WalletEngineWebViewOutdated", detail: "too old" }

/** The boot's trouble after the page posted each state in turn. */
function troubleOver(...states: (WalletState | undefined)[]) {
  return states.reduce<BootTrouble | undefined>(
    (last, state) => troubleAfter(last, wayIn(state, IDLE, NOW)),
    undefined,
  )
}

const blocked = (
  state: WalletState | undefined,
  launch: Launch = FIRST_LAUNCH,
  trouble = troubleOver(state),
) => blockedFor(state, launch, trouble, wayIn(state, IDLE, NOW))

test("a boot in trouble blocks the app from its first failed try, offline apart from other faults", () => {
  assert.deepEqual(blocked(OFFLINE), { kind: "offline", trying: false })
  assert.deepEqual(blocked(BROKEN), { kind: "notStarted", failure: FAULT, trying: false })
  for (const state of [undefined, LOADING, READY, OPEN]) assert.equal(blocked(state), undefined)
})

test("the screen holds while the page tries again, and goes once a boot succeeds", () => {
  const retrying = troubleOver(BROKEN, LOADING)
  assert.deepEqual(blocked(LOADING, FIRST_LAUNCH, retrying), {
    kind: "notStarted",
    failure: FAULT,
    trying: true,
  })
  assert.deepEqual(blocked(LOADING, FIRST_LAUNCH, troubleOver(OFFLINE, LOADING)), {
    kind: "offline",
    trying: true,
  })
  assert.equal(troubleOver(BROKEN, LOADING, READY), undefined)
  // A sign-in past its wait has a booted wallet.
  const finding = { ...LOADING, signIn: { step: "finding", since: NOW } } as const
  assert.equal(troubleOver(BROKEN, finding), undefined)
  assert.equal(blocked(OPEN, FIRST_LAUNCH, troubleOver(BROKEN, OPEN)), undefined)
})

test("the trouble keeps its object while the page posts the same failure", () => {
  const first = troubleAfter(undefined, wayIn(BROKEN, IDLE, NOW))
  assert.equal(troubleAfter(first, wayIn(BROKEN, IDLE, NOW)), first)
  const offline = troubleAfter(undefined, wayIn(OFFLINE, IDLE, NOW))
  assert.equal(troubleAfter(offline, wayIn({ ...OFFLINE }, IDLE, NOW)), offline)
  const again: EngineFailure = { ...FAULT, report: "r-2" }
  assert.deepEqual(troubleAfter(first, wayIn({ ...BROKEN, failure: again }, IDLE, NOW)), {
    kind: "failed",
    failure: again,
  })
})

test("a boot's failure offers Report only while a page runs to send it", () => {
  const trouble = troubleOver(BROKEN)
  assert.deepEqual(blocked(undefined, FIRST_LAUNCH, trouble), { kind: "notStarted", trying: true })
})

test("a start the native module refused says why: an old WebView, a build fault, or no start", () => {
  const refused = (name: string) => missedAt(FIRST_LAUNCH, 0, { name, detail: name })
  assert.deepEqual(blocked(undefined, missedAt(FIRST_LAUNCH, 0, WEBVIEW)), { kind: "webView" })
  assert.deepEqual(blocked(undefined, refused("WalletEnginePageMissing")), {
    kind: "build",
    detail: "WalletEnginePageMissing",
  })
  assert.deepEqual(blocked(undefined, refused("WalletEngineNoWindow")), {
    kind: "noPage",
    trying: false,
  })
  // Try again after a refusal spins while the page it started loads, until a state or its miss.
  const again = tookAt({ ...refused("WalletEngineNoWindow"), tries: 1 }, 1)
  assert.deepEqual(blocked(undefined, again), { kind: "noPage", trying: true })
  assert.deepEqual(blocked(undefined, missedAt(again, 1)), { kind: "noPage", trying: false })
})

test("a page that posts no state in time blocks the app, and Try again spins until the native module takes the start", () => {
  const stalled = missedAt(tookAt(FIRST_LAUNCH, 0), 0)
  assert.deepEqual(blocked(undefined, stalled), { kind: "noPage", trying: false })
  const again = { ...stalled, tries: 1 }
  assert.deepEqual(blocked(undefined, again), { kind: "noPage", trying: true })
  assert.deepEqual(blocked(undefined, tookAt(again, 1)), { kind: "noPage", trying: false })
  assert.deepEqual(blocked(undefined, missedAt(again, 1)), { kind: "noPage", trying: false })
  assert.equal(tookAt(again, 0), again)
  assert.equal(blocked(LOADING, again), undefined)
})

test("a miss counts once for its own try alone, so a refusal outlasts that try's timeout", () => {
  const refused = missedAt(FIRST_LAUNCH, 0, WEBVIEW)
  assert.equal(missedAt(refused, 0), refused)
  const later = { ...refused, tries: 1 }
  assert.equal(missedAt(later, 0), later)
})

test("a page of another protocol is a build fault, whatever else holds", () => {
  const newer = { ...BROKEN, protocol: PROTOCOL + 1 } as unknown as WalletState
  assert.deepEqual(blocked(newer), {
    kind: "build",
    detail: `page protocol ${PROTOCOL + 1}, app protocol ${PROTOCOL}`,
  })
})
