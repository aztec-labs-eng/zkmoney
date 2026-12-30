import assert from "node:assert/strict"
import { test } from "node:test"
import { screenFor, type AppScreen } from "../../../src/logic/screen/screen.ts"
import { PROTOCOL, type WalletState } from "../../../src/logic/engineClient/engineClient.ts"

const page = {
  protocol: PROTOCOL,
  build: "b",
  network: "sandbox",
  threads: true,
  prover: "wasm",
  prefs: { hideBalances: false, biometricUnlock: true },
} as const
const LOADING: WalletState = { ...page, wallet: "loading" }
const READY: WalletState = { ...page, wallet: "ready" }
const FAILED: WalletState = { ...page, wallet: "failed", failure: { code: "config.invalid" } }
const account = { address: "0x1f" }
const HOME: AppScreen = { name: "home", account }
const WAY_IN: AppScreen = { name: "wayIn" }
/** A page bundled from a build before the app's protocol, which posts no version. */
const UNVERSIONED = { ...READY, account, protocol: undefined } as unknown as WalletState
const NEWER = { ...READY, account, protocol: PROTOCOL + 1 } as unknown as WalletState
/** A page from before a sign-in asked for the @tag its passkey lacks, which the app answers. */
const OLDER = { ...READY, account, protocol: 19 } as unknown as WalletState

const cases: [what: string, state: WalletState | undefined, AppScreen][] = [
  ["a page that has posted nothing", undefined, WAY_IN],
  ["a wallet that is starting", LOADING, WAY_IN],
  ["a wallet that failed to start", FAILED, WAY_IN],
  ["a ready wallet with no account", READY, WAY_IN],
  ["a sign-in that opens an account", { ...READY, signIn: { step: "opening", since: 0 } }, WAY_IN],
  ["a signed-in account", { ...READY, account }, HOME],
  ["an account whose wallet is restarting", { ...LOADING, account }, HOME],
  ["a page with no protocol version", UNVERSIONED, { name: "outdated", protocol: undefined }],
  ["a page of a newer protocol", NEWER, { name: "outdated", protocol: PROTOCOL + 1 }],
  ["a page of an older protocol", OLDER, { name: "outdated", protocol: 19 }],
]

for (const [what, state, screen] of cases) {
  test(`${what} shows the ${screen.name} screen`, () => {
    assert.deepEqual(screenFor(state), screen)
  })
}
