import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineAccount, EngineState } from "@obsidion/mobile-engine/protocol"
import { screenFor, type AppScreen } from "./screen.ts"

const page = { protocol: 1, build: "b", network: "sandbox", threads: true, prover: "wasm" } as const
const LOADING: EngineState = { ...page, wallet: "loading" }
const READY: EngineState = { ...page, wallet: "ready" }
const FAILED: EngineState = { ...page, wallet: "failed", failure: { code: "config.invalid" } }
const account: EngineAccount = { address: "0x1f", role: "sign-up", backupEligible: true }
const HOME: AppScreen = { name: "home", account }
const SIGN_IN: AppScreen = { name: "signIn" }
const ENGINE: AppScreen = { name: "engine" }
/** A page bundled from a build before the app's protocol, which posts no version. */
const UNVERSIONED = { ...READY, account, protocol: undefined } as unknown as EngineState
const NEWER = { ...READY, account, protocol: 2 } as unknown as EngineState

const cases: [what: string, state: EngineState | undefined, signingIn: boolean, AppScreen][] = [
  ["a page that has posted nothing", undefined, false, ENGINE],
  ["a wallet that is starting", LOADING, false, ENGINE],
  ["a wallet that failed to start", FAILED, false, ENGINE],
  ["a ready wallet with no account", READY, false, SIGN_IN],
  ["a signed-in account", { ...READY, account }, false, HOME],
  ["a wallet that restarts during a sign-in", LOADING, true, SIGN_IN],
  ["an account whose wallet is restarting", { ...LOADING, account }, false, HOME],
  [
    "a page with no protocol version",
    UNVERSIONED,
    false,
    { name: "outdated", protocol: undefined },
  ],
  ["a page of a newer protocol", NEWER, true, { name: "outdated", protocol: 2 }],
]

for (const [what, state, signingIn, screen] of cases) {
  test(`${what} shows the ${screen.name} screen`, () => {
    assert.deepEqual(screenFor(state, signingIn), screen)
  })
}
