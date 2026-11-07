import assert from "node:assert/strict"
import { test } from "node:test"
import { ESLint } from "eslint"
import { migrated } from "../index.mjs"

const eslint = new ESLint({
  cwd: import.meta.dirname,
  overrideConfigFile: true,
  overrideConfig: migrated({
    tsconfigRootDir: import.meta.dirname,
    debt: true,
    react: ["src/probe.ts"],
  }),
})
const lint = async (code) => {
  const [result] = await eslint.lintText(code, { filePath: `${import.meta.dirname}/src/probe.ts` })
  return result.messages.map((m) => m.message)
}
const effect = (messages) => messages.filter((m) => m.includes("Effect state (ZKM-1720)"))

test("an effect hook through any name of react's module is effect debt", async () => {
  for (const code of [
    'import { useEffect } from "react"\nuseEffect(() => {}, [])\n',
    'import { useEffect as run } from "react"\nrun(() => {}, [])\n',
    'import React from "react"\nReact.useEffect(() => {}, [])\n',
    'import R from "react"\nR.useEffect(() => {}, [])\n',
    'import * as R from "react"\nR.useEffect(() => {}, [])\n',
    'import { default as R } from "react"\nR.useEffect(() => {}, [])\n',
  ])
    assert.ok(effect(await lint(code)).length > 0, code)
})

test("each effect hook call is its own debt; the import is none", async () => {
  const twice = 'import { useEffect } from "react"\nuseEffect(() => {}, [])\nuseEffect(() => {}, [])\n'
  assert.equal(effect(await lint(twice)).length, 2)
  assert.deepEqual(effect(await lint('import { useEffect } from "react"\nexport { useState } from "x"\n')), [])
})

const ALIAS = "Import React's state and effect hooks from react where they run; do not re-export or alias them."
test("an alias of react or of an effect hook is banned, and its calls stay effect debt", async () => {
  for (const [code, calls] of [
    ['import R from "react"\nconst react = R\nreact.useEffect(() => {}, [])\n', 1],
    ['import * as R from "react"\nconst { useEffect: run } = { useEffect: R.useEffect }\nexport { R }\n', 1],
    ['import { useEffect } from "react"\nconst run = useEffect\nrun(() => {}, [])\nrun(() => {}, [])\n', 2],
    ['import R from "react"\nconst run = R.useEffect\nrun(() => {}, [])\n', 1],
    ['import { default as R } from "react"\nconst react = R\nreact.useEffect(() => {}, [])\n', 1],
  ]) {
    const messages = await lint(code)
    assert.ok(messages.includes(ALIAS), code)
    assert.equal(effect(messages).length, calls, code)
  }
})

test("react's other hooks are not effect debt", async () => {
  assert.deepEqual(effect(await lint('import { useState } from "react"\nuseState(0)\n')), [])
})

const INLINE = "Do not configure rules in a comment."
test("a comment that configures rules fails, quoted or not", async () => {
  for (const comment of [
    '/* eslint "no-restricted-syntax": "off", "local/page-singleton": "off" */',
    "/* eslint no-restricted-syntax: 0 */",
    '/*eslint "local/tagged-disable": "warn"*/',
  ])
    assert.ok((await lint(`${comment}\nexport const a = 1\n`)).includes(INLINE), comment)
})

const SWALLOWED = "Do not swallow errors."
const swallows = async (handler) =>
  (await lint(`export const p = (q: Promise<number>) => q.catch(${handler})\n`)).includes(SWALLOWED)
test("a rejection handler that yields a value without reading its error swallows it", async () => {
  for (const handler of [
    "(err) => undefined",
    '(err) => "fallback"',
    "() => null",
    "(_e) => 0",
    "function (err) { return [] }",
  ])
    assert.ok(await swallows(handler), handler)
})

test("a rejection handler that reads or rethrows its error passes", async () => {
  for (const handler of ["(e) => e", "(e) => e.message", "(e) => { throw e }"])
    assert.equal(await swallows(handler), false, handler)
})

const MODULE = "Module state: keep it in a store the session builds."
const moduleState = async (code) => (await lint(code)).filter((m) => m === MODULE).length
test("a top-level class instance or static instance is module state", async () => {
  for (const code of [
    "class Driver {}\nexport const driver = new Driver()\n",
    "export const held = { store: new Driver() }\n",
    "export const shared = Driver.instance\n",
  ])
    assert.equal(await moduleState(code), 1, code)
})

test("a value builtin or an instance made per call is not module state", async () => {
  for (const code of [
    "export const encoder = new TextEncoder()\n",
    'export const format = new Intl.DateTimeFormat("en-US")\n',
    "export const bytes = new Uint8Array([1])\n",
    "export const make = () => new Driver()\n",
  ])
    assert.equal(await moduleState(code), 0, code)
})

const SINGLETON = "A page singleton (ZKM-1778): take it from openPage or openSession."
test("the contract service's static instance is a page singleton through any import", async () => {
  for (const code of [
    'import { ContractService } from "@obsidion/sdk"\nexport const s = () => ContractService.getInstance()\n',
    'import { ContractService as C } from "@obsidion/sdk"\nexport const s = () => C.getInstance()\n',
    'import * as sdk from "@obsidion/sdk"\nexport const s = () => sdk.ContractService.getInstance()\n',
  ])
    assert.equal((await lint(code)).filter((m) => m === SINGLETON).length, 1, code)
})

const HELD = "A view holds no wallet or contract service (ZKM-1852): the flow reads it with readyValue."
const held = async (code) => (await lint(code)).filter((m) => m === HELD).length
test("a view's useResource of the wallet or contract service is debt, through any import", async () => {
  for (const code of [
    'import { useResource } from "@obsidion/front-core"\nexport const a = (s: any) => useResource(s.wallet)\n',
    'import { useResource as r } from "@obsidion/front-core/hooks"\nexport const a = (s: any) => r(s?.contractService)\n',
    'import * as fc from "@obsidion/front-core"\nexport const a = (s: any) => fc.useResource(s.wallet!)\n',
    'import { useResource } from "../hooks/useResource"\nexport const a = () => useResource(useS()["wallet"])\n',
    'import { useResource } from "@obsidion/front-core"\nexport const read = useResource\n',
  ])
    assert.equal(await held(code), 1, code)
})

test("useResource of another session resource is no held service", async () => {
  for (const code of [
    'import { useResource } from "@obsidion/front-core"\nexport const a = (s: any) => useResource(s.token)\n',
    'import { useResource } from "./other"\nexport const a = (s: any) => useResource(s.wallet)\n',
    'import { useResource } from "@obsidion/front-core"\nexport const a = (wallet: any) => useResource(wallet)\n',
  ])
    assert.equal(await held(code), 0, code)
})

const RANGE = "Disable one line, with eslint-disable-next-line."
test("a block or file-wide disable fails, tagged or not, with or without rules", async () => {
  for (const comment of [
    "/* eslint-disable -- ZKM-1778 */",
    "/* eslint-disable no-restricted-syntax -- ZKM-1778 */",
    "/* eslint-disable */",
    "// eslint-disable -- ZKM-1778",
  ])
    assert.ok((await lint(`${comment}\nexport let held = 1\n`)).includes(RANGE), comment)
})

test("a disable quoted in a string or template is no comment", async () => {
  for (const code of [
    'export const example = "/* eslint-disable -- ZKM-1778 */"\n',
    "export const example = `\n/* eslint-disable */\n// eslint-disable -- ZKM-1778\n`\n",
    "/* eslint-disable */\nexport const example = `/* eslint-disable */`\n",
  ])
    assert.equal((await lint(code)).filter((m) => m === RANGE).length, code.startsWith("/*") ? 1 : 0, code)
})

test("a tagged next-line disable passes", async () => {
  const code = "// eslint-disable-next-line no-restricted-syntax -- ZKM-1778\nexport let held = 1\n"
  assert.deepEqual(await lint(code), [])
})

const lintAt = async (file, code) => {
  const [result] = await eslint.lintText(code, { filePath: `${import.meta.dirname}/${file}` })
  return result.messages.map((m) => m.message)
}
const count = (messages, text) => messages.filter((m) => m === text).length

const CURRENT = "Take the session the code runs in, not the current one (openedSession.get(), session())."
test("code outside React reads no current session, through any import", async () => {
  for (const [code, reads] of [
    ['import { openedSession } from "../session/session"\nexport const a = () => openedSession.get()\n', 1],
    ['import { openedSession as o } from "./session"\nexport const a = () => o.get()\n', 1],
    ['import { session } from "../../session/session"\nexport const a = () => [session(), session()]\n', 2],
    ['import * as s from "../session/session"\nexport const a = () => [s.session(), s.openedSession.get()]\n', 2],
    ['export const a = async () => {\n  const { session: o } = await import("../session/session")\n  return o()\n}\n', 1],
    ['export const a = async () => {\n  const m = await import("../session/session")\n  return m.openedSession.get()\n}\n', 1],
    ['export const a = async () => (await import("../session/session")).session()\n', 1],
    ['export const a = async () => {\n  let m: any\n  m = await import("../session/session")\n  return m.session()\n}\n', 1],
    ['export const a = async () => {\n  let o: any\n  ;({ openedSession: o } = await import("../session/session"))\n  return o.get()\n}\n', 1],
  ])
    assert.equal(count(await lintAt("src/flow.ts", code), CURRENT), reads, code)
  const script = 'import { openedSession } from "../src/session/session"\nexport const a = () => openedSession.get()\n'
  assert.equal(count(await lintAt("scripts/fixture.ts", script), CURRENT), 1)
  assert.equal(count(await lintAt("src/flow.test.ts", script), CURRENT), 1)
})

test("a subscription, a type, another module, the defining module and a test read no current session", async () => {
  for (const [file, code] of [
    ["src/View.tsx", 'import { openedSession } from "../session/session"\nexport const a = (u: any) => u(openedSession)\n'],
    ["src/flow.ts", 'import type { Session } from "../session/session"\nexport const a = (s: Session) => s\n'],
    ["src/flow.ts", 'import { session } from "../dev/demoFlag"\nexport const a = () => session()\n'],
    ["src/session/session.ts", "const c: any = 0\nexport const openedSession = c\nexport const a = () => openedSession.get()\n"],
    ["test/flow.test.ts", 'import { openedSession } from "../src/session/session"\nopenedSession.get()\n'],
  ])
    assert.equal(count(await lintAt(file, code), CURRENT), 0, `${file}: ${code}`)
})

const UNTAGGED = "Name the issue that removes this disable: `-- ZKM-<n>`."
test("a disable in any package file names its issue and disables one line", async () => {
  for (const file of ["test/view.test.tsx", "scripts/fixture.ts", "e2e/support.ts", "vite.config.ts"]) {
    const untagged = "// eslint-disable-next-line no-restricted-syntax\nexport const a = 1\n"
    assert.ok((await lintAt(file, untagged)).includes(UNTAGGED), file)
    assert.ok((await lintAt(file, "/* eslint-disable -- ZKM-1778 */\nexport const a = 1\n")).includes(RANGE), file)
  }
})

const RULELESS = "Name the rules this disable turns off."
test("a same-line disable cannot hide its own missing rules or tag", async () => {
  for (const file of ["src/probe.ts", "test/view.test.tsx"]) {
    const messages = await lintAt(file, "export const a = 1 // eslint-disable-line\n")
    assert.ok(messages.includes(RULELESS), file)
    const named = await lintAt(file, "export const a = 1 // eslint-disable-line local/tagged-disable\n")
    assert.ok(named.includes(UNTAGGED), file)
  }
  const tagged = "export let held = 1 // eslint-disable-line no-restricted-syntax -- ZKM-1778\n"
  assert.deepEqual(await lintAt("src/probe.ts", tagged), [])
})

test("no disable hides a missing tag, not even a tagged disable of the tag rule", async () => {
  const code =
    "// eslint-disable-next-line local/tagged-disable -- ZKM-1778\n" +
    "// eslint-disable-next-line no-restricted-syntax\n" +
    "export let held = 1\n"
  const messages = await lintAt("src/probe.ts", code)
  assert.ok(messages.includes(UNTAGGED), messages.join("\n"))
})

test("an inline config cannot turn the disable checks off", async () => {
  const code =
    '/* eslint "local/tagged-disable": "off" */\n' +
    "// eslint-disable-next-line no-restricted-syntax\n" +
    "export let held = 1\n"
  const messages = await lintAt("src/probe.ts", code)
  assert.ok(messages.includes(UNTAGGED), messages.join("\n"))
  assert.ok(messages.includes("Do not configure rules in a comment."), messages.join("\n"))
})

const STORAGE = "Read and write through a persistent store on the Database, or the platform storage helpers."
const touches = (messages) => messages.filter((m) => m.endsWith(STORAGE)).length
test("source outside platform storage, migrations and dev touches no browser storage", async () => {
  for (const code of [
    'localStorage.getItem("a")\n',
    "export const s = () => window.sessionStorage\n",
    "export const has = () => typeof indexedDB\n",
  ]) {
    assert.equal(touches(await lintAt("src/feature.ts", code)), 1, code)
    assert.equal(touches(await lintAt("src/storageMigrations/old.ts", `/** Storage migration: a. Remove when b. */\n${code}`)), 0, code)
  }
  const none = 'export const labels = { localStorage: "Sign-in" }\nexport const k = (d: any) => [d.sessionStorage(), "indexedDB"]\n'
  assert.equal(touches(await lintAt("src/feature.ts", none)), 0)
})

const HEADER = 'Open a storage migration with "/** Storage migration: <what it carries>. Remove when <condition>. */".'
test("a storage migration opens with a comment that names it and when it goes", async () => {
  const file = "src/storageMigrations/transfers.ts"
  const stated = "/** Storage migration: the transfer rows. Remove when no device holds them. */"
  for (const code of [
    "export {}\n",
    "/** The transfer rows. */\n// Remove when x\nexport {}\n",
    `import { a } from "./a"\n${stated}\nexport { a }\n`,
    "/** Remove when x. */\nexport {}\n",
    "// Storage migration: the rows. Remove when gone.\nexport {}\n",
  ])
    assert.equal(count(await lintAt(file, code), HEADER), 1, code)
  for (const code of [
    `${stated}\nexport {}\n`,
    "/**\n * Storage migration: the transfer rows. Remove\n * when no device holds them.\n */\nexport {}\n",
    "\n/**\n * The transfer rows. Storage\n * migration: Remove when no device holds them.\n */\nexport {}\n",
  ])
    assert.equal(count(await lintAt(file, code), HEADER), 0, code)
  assert.equal(count(await lintAt("src/transfers.ts", "export {}\n"), HEADER), 0)
})

test("platform storage and the listed dev code may touch browser storage", async () => {
  const exempt = new ESLint({
    cwd: import.meta.dirname,
    overrideConfigFile: true,
    overrideConfig: migrated({
      tsconfigRootDir: import.meta.dirname,
      debt: true,
      react: ["src/probe.ts"],
      platformStorage: ["src/platform/storage/**"],
      browserStorage: ["src/dev/**/*.ts"],
    }),
  })
  const use = 'localStorage.getItem("a")\n'
  const at = async (file) => {
    const [result] = await exempt.lintText(use, { filePath: `${import.meta.dirname}/${file}` })
    return touches(result.messages.map((m) => m.message))
  }
  assert.equal(await at("src/platform/storage/tabStash.ts"), 0)
  assert.equal(await at("src/dev/configDraft.ts"), 0)
  assert.equal(await at("src/features/foo.ts"), 1)
})

const TIMER = "No timer or poll in a view or hook: run it as a runtime task, or read the clock store."
test("a view or a file that defines a hook starts no timer or pace poll", async () => {
  for (const [file, code] of [
    ["src/View.tsx", "export const View = () => { setTimeout(() => {}, 1); return null }\n"],
    ["src/View.tsx", "export const View = () => { window.setInterval(() => {}, 1); return null }\n"],
    ["src/useTick.ts", "export const useTick = (pace: any) => pace.every(1, () => {})\n"],
    ["src/ticks.ts", "export function useTick(s: any) {\n  return s.pace.after(1, () => {})\n}\n"],
    ["scripts/fixture.tsx", "export const F = (p: any) => { p.pace.wait(1); return null }\n"],
  ])
    assert.equal(count(await lintAt(file, code), TIMER), 1, `${file}: ${code}`)
})

test("engine code, a test and another object's every are no view timer", async () => {
  for (const [file, code] of [
    ["src/ticks.ts", "export const tick = (pace: any) => pace.every(1, () => {})\n"],
    ["src/ticks.ts", "export const later = () => setTimeout(() => {}, 1)\n"],
    ["src/View.tsx", "export const View = (xs: any) => { xs.every(Boolean); return null }\n"],
    ["test/view.test.tsx", "setTimeout(() => {}, 1)\n"],
    ["src/View.test.tsx", "setTimeout(() => {}, 1)\n"],
  ])
    assert.equal(count(await lintAt(file, code), TIMER), 0, `${file}: ${code}`)
})

const MESSAGE = "Keep err.message out of a view: keep the error's code and render its copy."
test("a view reads no error's message into state or onto the screen", async () => {
  for (const code of [
    "export const f = (set: any) => { try { set(1) } catch (x) { set((x as any).message) } }\n",
    "export const f = (p: Promise<void>, set: any) => p.catch((failure) => set(failure.message))\n",
    "export const f = (p: Promise<void>, set: any) => p.then(() => {}, (r) => set(r.message))\n",
    "export const f = (c: unknown, set: any) => set((c as Error).message)\n",
    "class PublishError extends Error {}\nexport const f = (set: any) => set(new PublishError().message)\n",
    "export const f = (x: unknown) => <p>{x instanceof Error ? x.message : null}</p>\n",
    "export const V = (error: Error) => <p>{error.message}</p>\n",
    "export const V = (props: any) => <p title={props.error.message} />\n",
  ])
    assert.equal(count(await lintAt("src/View.tsx", code), MESSAGE), 1, code)
  const hook = "export const useError = (err: Error, set: any) => set(err.message)\n"
  assert.equal(count(await lintAt("src/useError.ts", hook), MESSAGE), 1, hook)
})

test("copy fields, a returned message, a write, a check and engine code are no error message in a view", async () => {
  for (const [file, code] of [
    ["src/View.tsx", "export const V = (notice: any) => <p>{notice.message}</p>\n"],
    ["src/View.tsx", "export function f(e: Error) {\n  return e.message\n}\n"],
    ["src/View.tsx", "export const f = (e: Error) => {\n  e.message = 'x'\n}\n"],
    ["src/View.tsx", "export const f = (e: Error) => e.message.includes('x')\n"],
    ["src/failure.ts", "export const f = (e: Error, set: any) => set(e.message)\n"],
    ["test/view.test.tsx", "export const f = (e: Error, set: any) => set(e.message)\n"],
  ])
    assert.equal(count(await lintAt(file, code), MESSAGE), 0, `${file}: ${code}`)
})

// A wallet package's path inside the test's own directory, as lint sees a file on disk.
const WALLET = "src/repo/packages/web-wallet/src"
test("a wallet source file's legacy channel is debt, reported at its first use", async () => {
  const code = 'export const a = 1\nwalletStorage.getItem("k")\nwalletStorage.setItem("k", "v")\n'
  const [result] = await eslint.lintText(code, { filePath: `${import.meta.dirname}/${WALLET}/features/x/store.ts` })
  const found = result.messages.filter((m) => m.ruleId === "local/legacy-store")
  assert.deepEqual(
    found.map((m) => [m.line, m.message]),
    [[2, "A legacy store (walletStorage): keep its records in a persistent store on the Database."]],
  )
  const tagged = `// eslint-disable-next-line local/legacy-store -- ZKM-1625\n${code.split("\n").slice(1).join("\n")}`
  assert.deepEqual(await lintAt(`${WALLET}/features/x/store.ts`, tagged), [])
})

test("storage migrations, channel implementations and other packages hold no legacy store", async () => {
  const code = 'walletStorage.getItem("k")\n'
  for (const file of [
    `${WALLET}/platform/storage/storageMigrations/old.ts`,
    `${WALLET}/platform/storage/walletStorage.ts`,
    "src/repo/packages/sdk/src/store.ts",
  ])
    assert.equal((await lintAt(file, code)).filter((m) => m.startsWith("A legacy store")).length, 0, file)
})

const LEGACY_READ = "A legacy read primitive (ZKM-1914): build a service or a query."
const legacyReads = async (code) => count(await lint(code), LEGACY_READ)
test("each use of a legacy read primitive is debt, through any import of its module", async () => {
  for (const [code, uses] of [
    ['import { readyValue } from "@obsidion/front-core"\nexport const a = (r: any) => readyValue(r)\n', 1],
    ['import { readyValue as ready } from "@obsidion/front-core"\nexport const a = (r: any) => ready(r)\n', 1],
    ['import * as fc from "@obsidion/front-core"\nexport const a = () => fc.resource("k", spec, get)\n', 1],
    ['import { resource, ON_START } from "../engine"\nexport const r = resource("r", ON_START, get)\n', 2],
    ['import { resource } from "./resource"\nexport const k = (n: string) => resource(n, spec, get)\n', 1],
    ['import { createExternalState } from "../lib/externalState"\nexport const s = createExternalState(0)\n', 1],
    ['import { readyValue } from "@obsidion/front-core"\nexport const ready = readyValue\n', 1],
  ])
    assert.equal(await legacyReads(code), uses, code)
})

test("types, other names and other modules are no legacy read", async () => {
  for (const code of [
    'import type { Resource } from "@obsidion/front-core"\nexport const a = (r: Resource<1>) => r\n',
    'import { readyValue } from "@obsidion/front-core"\nexport type R = typeof readyValue\n',
    'import { valueOf } from "@obsidion/front-core"\nexport const a = (r: any) => valueOf(r)\n',
    'import { resource } from "./other"\nexport const r = resource()\n',
    'import { useResource } from "../hooks/useResource"\nexport const a = (r: any) => useResource(r)\n',
  ])
    assert.equal(await legacyReads(code), 0, code)
})
