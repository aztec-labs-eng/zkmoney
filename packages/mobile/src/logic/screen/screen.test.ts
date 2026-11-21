import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineState } from "@obsidion/mobile-engine/protocol"
import { afterSignIn, asking, IDLE, type SignIn } from "../signIn/signIn.ts"
import { screenFor, type AppScreen } from "./screen.ts"

const page = {
  protocol: 1,
  build: "b",
  network: "sandbox",
  threads: true,
  prover: "wasm",
  prefs: { hideBalances: false },
} as const
const LOADING: EngineState = { ...page, wallet: "loading" }
const READY: EngineState = { ...page, wallet: "ready" }
const FAILED: EngineState = { ...page, wallet: "failed", failure: { code: "config.invalid" } }
const account = { address: "0x1f" }
const HOME: AppScreen = { name: "home", account }
const SIGN_IN: AppScreen = { name: "signIn" }
const ENGINE: AppScreen = { name: "engine" }
/** A page bundled from a build before the app's protocol, which posts no version. */
const UNVERSIONED = { ...READY, account, protocol: undefined } as unknown as EngineState
const NEWER = { ...READY, account, protocol: 2 } as unknown as EngineState

const RUNNING = asking(0)
const CLOSED = afterSignIn(undefined)
const REFUSED = afterSignIn({ ok: false, failure: { code: "passkey.none" } })

const cases: [what: string, state: EngineState | undefined, signIn: SignIn, AppScreen][] = [
  ["a page that has posted nothing", undefined, IDLE, ENGINE],
  ["a wallet that is starting", LOADING, IDLE, ENGINE],
  ["a wallet that failed to start", FAILED, IDLE, ENGINE],
  ["a ready wallet with no account", READY, IDLE, SIGN_IN],
  ["a signed-in account", { ...READY, account }, IDLE, HOME],
  ["a wallet that restarts during a sign-in", LOADING, RUNNING, SIGN_IN],
  ["an account whose wallet is restarting", { ...LOADING, account }, IDLE, HOME],
  ["a sign-in asked before the page posts", undefined, RUNNING, SIGN_IN],
  ["a passkey sheet closed while the wallet starts", LOADING, CLOSED, SIGN_IN],
  ["a sign-in that failed while the wallet starts", FAILED, REFUSED, SIGN_IN],
  ["an account that opened during a sign-in", { ...LOADING, account }, RUNNING, HOME],
  ["a page with no protocol version", UNVERSIONED, IDLE, { name: "outdated", protocol: undefined }],
  ["a page of a newer protocol", NEWER, RUNNING, { name: "outdated", protocol: 2 }],
]

for (const [what, state, signIn, screen] of cases) {
  test(`${what} shows the ${screen.name} screen`, () => {
    assert.deepEqual(screenFor(state, signIn), screen)
  })
}
