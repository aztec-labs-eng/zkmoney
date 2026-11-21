import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineState } from "@obsidion/mobile-engine/protocol"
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
const opening = { address: "0x1f" }
const account = {
  ...opening,
  balance: { atomic: "0", decimals: 6, symbol: "USDC", complete: true },
}
const HOME: AppScreen = { name: "home", account }
const WAY_IN: AppScreen = { name: "wayIn" }
/** A page bundled from a build before the app's protocol, which posts no version. */
const UNVERSIONED = { ...READY, account, protocol: undefined } as unknown as EngineState
const NEWER = { ...READY, account, protocol: 2 } as unknown as EngineState

const cases: [what: string, state: EngineState | undefined, AppScreen][] = [
  ["a page that has posted nothing", undefined, WAY_IN],
  ["a wallet that is starting", LOADING, WAY_IN],
  ["a wallet that failed to start", FAILED, WAY_IN],
  ["a ready wallet with no account", READY, WAY_IN],
  ["a sign-in that runs", { ...READY, signIn: { step: "finding", since: 0 } }, WAY_IN],
  ["an account whose first balance is not read", { ...READY, account: opening }, WAY_IN],
  ["a signed-in account with its balance", { ...READY, account }, HOME],
  ["an account whose wallet is restarting", { ...LOADING, account }, HOME],
  ["a page with no protocol version", UNVERSIONED, { name: "outdated", protocol: undefined }],
  ["a page of a newer protocol", NEWER, { name: "outdated", protocol: 2 }],
]

for (const [what, state, screen] of cases) {
  test(`${what} shows the ${screen.name} screen`, () => {
    assert.deepEqual(screenFor(state), screen)
  })
}
