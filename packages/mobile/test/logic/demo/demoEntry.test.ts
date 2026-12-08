import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import type { EngineFailure, SignInStep } from "@obsidion/mobile-engine/protocol"
import { copy as rowCopy } from "../../../src/views/ActivityItemRow/ActivityItemRow.copy.ts"
import { copy as payCopy } from "../../../src/views/PaySheet/PaySheet.copy.ts"
import {
  createAppearance,
  type AppearanceChoice,
} from "../../../src/logic/appearance/appearance.ts"
import { signInRoute } from "../../../src/logic/passkey/passkey.ts"
import { afterSignIn, IDLE, type SignIn } from "../../../src/logic/signIn/signIn.ts"
import { walletFirst, type WalletSheet } from "../../../src/logic/walletFirst/walletFirst.ts"
import { wayIn } from "../../../src/logic/wayIn/wayIn.ts"
import { STEPS, type DemoClock } from "../../../src/logic/demo/demoEngine.ts"
import { DEMO_ENTRY, offersDemo, startDemo } from "../../../src/logic/demo/demoEntry.ts"
import { isDemoLink } from "../../../src/logic/demo/demoState.ts"
import type { WalletState } from "../../../src/logic/engineClient/engineClient.ts"

const VIEWS = resolve(dirname(fileURLToPath(import.meta.url)), "../../../src/views")
const LOOK: AppearanceChoice = { theme: "light", background: "fine" }

/** The page's state with nobody signed in. */
const SIGNED_OUT: WalletState = {
  protocol: 27,
  build: "test",
  network: "staging",
  wallet: "ready",
  threads: false,
  prover: "native",
}

const SHEETS: Record<WalletSheet["kind"], WalletSheet> = {
  firstRun: { kind: "firstRun", closed: false },
  accounts: { kind: "accounts", tags: ["theo", "leo"], closed: true },
  welcomeBack: { kind: "welcomeBack", tag: "theo", closed: true },
  noWallet: { kind: "noWallet", failure: { code: "wallet.none", detail: "" } },
  notUpgraded: { kind: "notUpgraded", webWallet: "https://zk.money" },
  noPasskey: { kind: "noPasskey" },
  needsTag: { kind: "needsTag" },
}

/** A clock whose waits end only when the test ticks it. */
function manualClock() {
  let now = 0
  const waiting: (() => void)[] = []
  const clock: DemoClock = {
    now: () => now,
    wait: (ms) =>
      new Promise((resolve) =>
        waiting.push(() => {
          now += ms
          resolve()
        }),
      ),
  }
  return {
    clock,
    async tick(times = 1) {
      for (let i = 0; i < times; i++) {
        for (const go of waiting.splice(0)) go()
        await new Promise((resolve) => setImmediate(resolve))
      }
    },
  }
}

/** Every view file, by its path under src/views. */
function views(): Map<string, string> {
  const files = new Map<string, string>()
  for (const entry of readdirSync(VIEWS, { recursive: true, encoding: "utf8" })) {
    if (entry.endsWith(".tsx")) files.set(entry, readFileSync(join(VIEWS, entry), "utf8"))
  }
  return files
}

test("every way-in sheet opens the demo while no sign-in runs, a failed Log in's included, with no state too", () => {
  const refused = (failure: EngineFailure) => afterSignIn({ ok: false, failure })
  const noWallet = refused({
    code: "passkey.refused",
    refusal: { name: "NoWalletForPasskeyError", message: "No wallet" },
  })
  const ways: [WalletSheet["kind"], SignIn, { tag: string; registering?: true }[]][] = [
    ["firstRun", IDLE, []],
    ["accounts", IDLE, [{ tag: "theo" }, { tag: "leo" }]],
    ["welcomeBack", IDLE, [{ tag: "theo" }]],
    ["welcomeBack", IDLE, [{ tag: "theo", registering: true }]],
    ["noWallet", noWallet, []],
    [
      "notUpgraded",
      refused({ code: "identity.unverified", notUpgraded: { webWallet: "https://zk.money" } }),
      [],
    ],
    ["noPasskey", refused({ code: "passkey.none" }), []],
  ]
  for (const [kind, signIn, remembered] of ways) {
    const { sheet } = walletFirst(wayIn(SIGNED_OUT, signIn, 0), remembered, false)
    assert.equal(sheet?.kind, kind)
    assert.equal(offersDemo(SIGNED_OUT, sheet), true, kind)
    assert.equal(offersDemo(undefined, sheet), true, kind)
  }
  assert.equal(offersDemo(SIGNED_OUT, undefined), false)
})

test("a signed-in account, or a sign-in at any step, never opens the demo, whatever sheet is up", () => {
  const signedIn = startDemo(LOOK, () => undefined).engine.getState()
  assert.ok(signedIn?.account)
  const steps: SignInStep[] = ["waiting", "finding", "needsTag", "clearing", "opening"]
  const signingIn = steps.map(
    (step): WalletState => ({ ...SIGNED_OUT, signIn: { step, since: 0 } }),
  )
  for (const state of [signedIn, ...signingIn]) {
    for (const sheet of Object.values(SHEETS)) assert.equal(offersDemo(state, sheet), false)
  }
})

test("one constant picks the entry: a hold of 2 seconds on the way-in sheet's title", () => {
  assert.deepEqual(DEMO_ENTRY, { kind: "hold", ms: 2_000 })
  const files = views()
  const holds = [...files].filter(([, source]) => /onLongPress|delayLongPress/.test(source))
  assert.deepEqual(
    holds.map(([path]) => path),
    [join("WayInSheet", "WayInSheet.tsx")],
  )
  const sheet = holds[0]![1]
  assert.deepEqual(
    [...sheet.matchAll(/delayLongPress=\{([^}]*)\}/g)].map(([, ms]) => ms),
    ["DEMO_ENTRY.ms"],
  )
  assert.match(sheet, /DEMO_ENTRY\.kind === "hold"/)
  assert.match(sheet, /DEMO_ENTRY\.kind === "link"/)
  // The phone taps once when the hold registers, before the finger lifts.
  assert.match(sheet, /onLongPress=\{\(\) => \{\s*held\.current = true\s*haptic\("held"\)/)
  const opening = [...files].filter(([, source]) => /\bonDemo\b/.test(source)).map(([path]) => path)
  assert.deepEqual(opening.sort(), [join("Root", "Root.tsx"), join("WayInSheet", "WayInSheet.tsx")])
})

test("the demo's passkey step is simulated, says so, and asks for no passkey", async () => {
  const { clock, tick } = manualClock()
  const { engine } = startDemo(LOOK, () => undefined, clock)
  assert.equal(engine.demo, true)
  // No passkey domain, so the app has no route to a passkey, and the demo refuses one.
  assert.equal(engine.passkeyDomain, undefined)
  assert.equal(signInRoute(engine.passkeyDomain, engine.getState()?.network, undefined), undefined)
  assert.equal((await engine.signInWithPasskey())?.ok, false)

  const steps: string[] = []
  engine.payment.subscribe(() => steps.push(engine.payment.get()?.step ?? "none"))
  const sent = engine.requestSigned("send", { tag: "ada-lumen", amount: "1.00" })
  // The clock alone moves it past the passkey: nothing waits on a tap or a passkey's answer.
  await tick(STEPS.length)
  assert.ok((await sent).ok)
  assert.deepEqual(steps.slice(0, 5), ["preparing", "passkey", "proving", "sending", "sent"])
  assert.match(payCopy.demo.passkey.line, /^In the real app, your passkey approves this/)
})

test("a demo paylink says it's a demo when shared again from Wallet, Activity or its detail sheet", async () => {
  const { clock, tick } = manualClock()
  const { engine } = startDemo(LOOK, () => undefined, clock)
  const made = engine.requestSigned("createPaylink", { amount: "4.00" })
  await tick(STEPS.length)
  const reply = await made
  assert.ok(reply.ok)
  assert.ok(isDemoLink(reply.value.url))
  assert.equal(isDemoLink("https://zk.money/pay/1"), false)
  assert.match(rowCopy.demo.shareText, /demo paylink .+\. It opens nothing\.$/)
  // A row's Share and the detail sheet's both send through sharePaylink, which reads the link.
  const files = views()
  assert.match(
    files.get(join("ActivityItemRow", "ActivityItemRow.tsx"))!,
    /isDemoLink\(url\) \? copy\.demo\.shareText : copy\.shareText/,
  )
  assert.match(
    files.get(join("TxDetailSheet", "TxDetailSheet.tsx"))!,
    /sharePaylink\(url, amount\)/,
  )
})

test("the demo's look starts as the phone's, and changes in memory alone", () => {
  const writes: string[] = []
  const phone = createAppearance(
    { appearance: () => JSON.stringify(LOOK), setAppearance: (json) => void writes.push(json) },
    () => undefined,
  )
  const shown: AppearanceChoice[] = []
  const { appearance } = startDemo(phone.get(), (choice) => void shown.push(choice))
  appearance.set({ theme: "dark", background: "flat" })
  assert.deepEqual(appearance.get(), { theme: "dark", background: "flat" })
  assert.deepEqual(shown, [LOOK, { theme: "dark", background: "flat" }])
  assert.deepEqual(phone.get(), LOOK)
  assert.deepEqual(writes, [])
})
