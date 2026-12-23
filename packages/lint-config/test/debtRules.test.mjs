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
  return result.messages
}
// The messages a rule reports; the disable checks share one rule, so they also match a message id.
const by = (messages, ruleId, messageId) =>
  messages.filter((m) => m.ruleId === ruleId && (messageId === undefined || m.messageId === messageId))
const count = (messages, ruleId, messageId) => by(messages, ruleId, messageId).length
const effect = (messages) => by(messages, "local/effect-hook")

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

const aliased = (messages) =>
  count(messages, "local/hook-alias") + count(messages, "no-restricted-syntax") > 0
test("an alias of react or of an effect hook is banned, and its calls stay effect debt", async () => {
  for (const [code, calls] of [
    ['import R from "react"\nconst react = R\nreact.useEffect(() => {}, [])\n', 1],
    ['import * as R from "react"\nconst { useEffect: run } = { useEffect: R.useEffect }\nexport { R }\n', 1],
    ['import { useEffect } from "react"\nconst run = useEffect\nrun(() => {}, [])\nrun(() => {}, [])\n', 2],
    ['import R from "react"\nconst run = R.useEffect\nrun(() => {}, [])\n', 1],
    ['import { default as R } from "react"\nconst react = R\nreact.useEffect(() => {}, [])\n', 1],
  ]) {
    const messages = await lint(code)
    assert.ok(aliased(messages), code)
    assert.equal(effect(messages).length, calls, code)
  }
})

test("react's other hooks are not effect debt", async () => {
  assert.deepEqual(effect(await lint('import { useState } from "react"\nuseState(0)\n')), [])
})

const disables = (messages, messageId) => count(messages, "local/tagged-disable", messageId)
test("a comment that configures rules fails, quoted or not", async () => {
  for (const comment of [
    '/* eslint "no-restricted-syntax": "off", "local/page-singleton": "off" */',
    "/* eslint no-restricted-syntax: 0 */",
    '/*eslint "local/tagged-disable": "warn"*/',
  ])
    assert.equal(disables(await lint(`${comment}\nexport const a = 1\n`), "inline"), 1, comment)
})

const swallows = async (handler) =>
  count(await lint(`export const p = (q: Promise<number>) => q.catch(${handler})\n`), "local/no-swallow") > 0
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

const moduleState = async (code) => count(await lint(code), "no-restricted-syntax")
const THROWN = /^Throw a WalletError/
const thrown = (messages) => by(messages, "no-restricted-syntax").filter((m) => THROWN.test(m.message))
test("a throw or rejection of a built-in error or any other Error class is banned", async () => {
  for (const code of [
    'export const f = () => {\n  throw new Error("x")\n}\n',
    'export const f = () => {\n  throw TypeError("x")\n}\n',
    "export const f = (o: string) => {\n  throw new RootKeyNotInstalledError(o)\n}\n",
    "export const f = (sdk: any) => {\n  throw new sdk.ApprovalNeededError()\n}\n",
    "export const f = (h: string) => Promise.reject(new ApprovalNeededError(h))\n",
    "export const f = (reject: any) => reject(new MigrationHaltedError())\n",
  ])
    assert.equal(thrown(await lint(code)).length, 1, code)
})

test("a WalletError, or an error a helper builds, may be thrown", async () => {
  for (const code of [
    'export const f = () => {\n  throw new WalletError("unknown")\n}\n',
    'export const f = (errors: any) => {\n  throw new errors.WalletError("unknown")\n}\n',
    "export const f = (e: unknown) => {\n  throw emptiedError(e)\n}\n",
    "export const f = () => new RootKeyNotInstalledError()\n",
  ])
    assert.deepEqual(thrown(await lint(code)), [], code)
})

test("without the debt rules, a package may throw its own Error classes but no built-in one", async () => {
  const lower = new ESLint({
    cwd: import.meta.dirname,
    overrideConfigFile: true,
    overrideConfig: migrated({ tsconfigRootDir: import.meta.dirname, react: ["src/probe.ts"] }),
  })
  const at = async (code) => {
    const [result] = await lower.lintText(code, { filePath: `${import.meta.dirname}/src/probe.ts` })
    return thrown(result.messages).length
  }
  assert.equal(await at('export const f = () => {\n  throw new Error("x")\n}\n'), 1)
  assert.equal(await at("export const f = (o: string) => {\n  throw new RootKeyNotInstalledError(o)\n}\n"), 0)
})

test("a top-level class instance or static instance is module state", async () => {
  for (const code of [
    "class Driver {}\nexport const driver = new Driver()\n",
    "export const held = { store: new Driver() }\n",
    "export const shared = Driver.instance\n",
  ])
    assert.equal(await moduleState(code), 1, code)
})

test("a top-level const that starts empty is module state", async () => {
  for (const code of [
    "export const seen: string[] = []\n",
    "export const memo: { id?: string } = {}\n",
    "export const flows = [] as string[]\n",
  ])
    assert.equal(await moduleState(code), 1, code)
})

test("a read-only empty const, a filled table or an empty value made per call is not module state", async () => {
  for (const code of [
    "export const NONE: readonly string[] = []\n",
    "export const NO_SOURCES: Readonly<{ a?: number }> = {}\n",
    "export const TABLE = [1, 2]\n",
    "export const make = () => { const rows: number[] = []; return rows }\n",
  ])
    assert.equal(await moduleState(code), 0, code)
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

test("an engine file the config lets keep module state still follows the engine's other rules", async () => {
  const engine = new ESLint({
    cwd: import.meta.dirname,
    overrideConfigFile: true,
    overrideConfig: [
      ...migrated({
        tsconfigRootDir: import.meta.dirname,
        debt: true,
        engine: ["src/engine/**"],
        moduleStateIgnores: ["src/engine/store.ts"],
      }),
      // The probe files sit in no tsconfig, so the type-aware rule is off.
      {
        files: ["src/engine/**"],
        languageOptions: { parserOptions: { projectService: false } },
        rules: { "@typescript-eslint/no-floating-promises": "off" },
      },
    ],
  })
  const code = 'export let depth = 0\nexport const f = () => {\n  throw new Error("x")\n}\n'
  const reports = async (file) => {
    const [result] = await engine.lintText(code, { filePath: `${import.meta.dirname}/${file}` })
    return by(result.messages, "no-restricted-syntax").map((m) => m.message)
  }
  const [kept, thrown] = await reports("src/engine/other.ts")
  assert.match(kept, /module level/)
  assert.deepEqual(await reports("src/engine/store.ts"), [thrown])
})

test("a React file the config lets keep module state still follows the React files' other rules", async () => {
  const react = new ESLint({
    cwd: import.meta.dirname,
    overrideConfigFile: true,
    overrideConfig: migrated({
      tsconfigRootDir: import.meta.dirname,
      debt: true,
      react: ["src/dev/**"],
      moduleStateIgnores: ["src/dev/fake.ts"],
    }),
  })
  const code = 'export let depth = 0\nexport const f = () => {\n  throw new Error("x")\n}\n'
  const reports = async (file) => {
    const [result] = await react.lintText(code, { filePath: `${import.meta.dirname}/${file}` })
    return by(result.messages, "no-restricted-syntax").map((m) => m.message)
  }
  const [kept, thrown] = await reports("src/dev/other.ts")
  assert.match(kept, /module level/)
  assert.deepEqual(await reports("src/dev/fake.ts"), [thrown])
})

test("the contract service's static instance is a page singleton through any import", async () => {
  for (const code of [
    'import { ContractService } from "@obsidion/sdk"\nexport const s = () => ContractService.getInstance()\n',
    'import { ContractService as C } from "@obsidion/sdk"\nexport const s = () => C.getInstance()\n',
    'import * as sdk from "@obsidion/sdk"\nexport const s = () => sdk.ContractService.getInstance()\n',
  ])
    assert.equal(count(await lint(code), "local/page-singleton"), 1, code)
})

const held = async (code) => count(await lint(code), "local/held-service")
test("each useResource call or alias is debt, through any import of the hook", async () => {
  for (const code of [
    'import { useResource } from "@obsidion/front-core"\nexport const a = (s: any) => useResource(s.wallet)\n',
    'import { useResource } from "@obsidion/front-core"\nexport const a = (s: any) => useResource(s.token)\n',
    'import { useResource as r } from "@obsidion/front-core/hooks"\nexport const a = (s: any) => r(s?.contractService)\n',
    'import * as fc from "@obsidion/front-core"\nexport const a = (s: any) => fc.useResource(s.savings)\n',
    'import { useResource } from "../hooks/useResource"\nexport const a = (wallet: any) => useResource(wallet)\n',
    'import { useResource } from "@obsidion/front-core"\nexport const read = useResource\n',
  ])
    assert.equal(await held(code), 1, code)
  const twice = 'import { useResource } from "@obsidion/front-core"\nexport const a = (s: any) => [useResource(s.a), useResource(s.b)]\n'
  assert.equal(await held(twice), 2)
})

test("another module's useResource, or a type of the hook, is no held service", async () => {
  for (const code of [
    'import { useResource } from "./other"\nexport const a = (s: any) => useResource(s.wallet)\n',
    'import type { useResource } from "@obsidion/front-core"\nexport type R = typeof useResource\n',
  ])
    assert.equal(await held(code), 0, code)
})

test("a block or file-wide disable fails, tagged or not, with or without rules", async () => {
  for (const comment of [
    "/* eslint-disable -- ZKM-1778 */",
    "/* eslint-disable no-restricted-syntax -- ZKM-1778 */",
    "/* eslint-disable */",
    "// eslint-disable -- ZKM-1778",
  ])
    assert.equal(disables(await lint(`${comment}\nexport let held = 1\n`), "range"), 1, comment)
})

test("a disable quoted in a string or template is no comment", async () => {
  for (const code of [
    'export const example = "/* eslint-disable -- ZKM-1778 */"\n',
    "export const example = `\n/* eslint-disable */\n// eslint-disable -- ZKM-1778\n`\n",
    "/* eslint-disable */\nexport const example = `/* eslint-disable */`\n",
  ])
    assert.equal(disables(await lint(code), "range"), code.startsWith("/*") ? 1 : 0, code)
})

test("a tagged next-line disable passes", async () => {
  const code = "// eslint-disable-next-line no-restricted-syntax -- ZKM-1778\nexport let held = 1\n"
  assert.deepEqual(await lint(code), [])
})

const lintAt = async (file, code) => {
  const [result] = await eslint.lintText(code, { filePath: `${import.meta.dirname}/${file}` })
  return result.messages
}

const CURRENT = "local/session-accessor"
test("code outside the session modules reaches for no current session", async () => {
  for (const [code, reads] of [
    ['export const a = (page: any) => page.current.open.get()\n', 1],
    ['export const a = (session: any) => session.page.current?.open.subscribe(() => {})\n', 1],
    ['export const a = (page: any) => {\n  const { open } = page.current\n  return open\n}\n', 1],
    ['export const a = (current: any) => current.open.get()\n', 1],
    ['export const a = (page: any) => {\n  const held = page.current\n  return held.open.get()\n}\n', 1],
    ['export const a = (page: any) => {\n  const { current: c } = page\n  return c.open.get()\n}\n', 1],
    ['export const a = (page: any) => {\n  const held = page.current\n  const again = held\n  return again.open.get()\n}\n', 1],
    ['export const a = (page: any) => {\n  const held = page.current\n  const { open } = held\n  return open\n}\n', 1],
  ])
    assert.equal(count(await lintAt("src/flow.ts", code), CURRENT), reads, code)
  const script = 'export const a = (page: any) => page.current.open.get()\n'
  assert.equal(count(await lintAt("scripts/fixture.ts", script), CURRENT), 1)
  assert.equal(count(await lintAt("src/flow.test.ts", script), CURRENT), 1)
})

test("a holder passed on, a ref's open call, the session modules and a test reach for no current session", async () => {
  for (const [file, code] of [
    ["src/flow.ts", 'import { stopSession } from "../session/currentSession"\nexport const a = (page: any) => stopSession(page.current)\n'],
    ["src/flow.ts", 'export const a = (latest: any, link: string) => latest.current.open(link)\n'],
    ["src/flow.ts", 'import { useRef } from "react"\nexport const useA = () => {\n  const overlay = useRef<HTMLDialogElement>(null)\n  const dialog = overlay.current\n  return dialog?.open\n}\n'],
    ["src/flow.ts", 'import type { RefObject } from "react"\nexport const a = (overlay: RefObject<HTMLDialogElement>) => {\n  const { current: dialog } = overlay\n  return dialog?.open\n}\n'],
    ["src/session/currentSession.ts", 'export const a = (current: any) => current.open.get()\n'],
    ["src/session/session.ts", 'export const a = (sessions: any) => sessions.current.open.get()\n'],
    ["test/flow.test.ts", 'export const a = (page: any) => page.current.open.get()\n'],
  ])
    assert.equal(count(await lintAt(file, code), CURRENT), 0, `${file}: ${code}`)
})

test("a disable in any package file names its issue and disables one line", async () => {
  for (const file of ["test/view.test.tsx", "scripts/fixture.ts", "e2e/support.ts", "vite.config.ts"]) {
    const untagged = "// eslint-disable-next-line no-restricted-syntax\nexport const a = 1\n"
    assert.equal(disables(await lintAt(file, untagged), "untagged"), 1, file)
    assert.equal(disables(await lintAt(file, "/* eslint-disable -- ZKM-1778 */\nexport const a = 1\n"), "range"), 1, file)
  }
})

test("a same-line disable cannot hide its own missing rules or tag", async () => {
  for (const file of ["src/probe.ts", "test/view.test.tsx"]) {
    const messages = await lintAt(file, "export const a = 1 // eslint-disable-line\n")
    assert.equal(disables(messages, "ruleless"), 1, file)
    const named = await lintAt(file, "export const a = 1 // eslint-disable-line local/tagged-disable\n")
    assert.equal(disables(named, "untagged"), 1, file)
  }
  const tagged = "export let held = 1 // eslint-disable-line no-restricted-syntax -- ZKM-1778\n"
  assert.deepEqual(await lintAt("src/probe.ts", tagged), [])
})

test("no disable hides a missing tag, not even a tagged disable of the tag rule", async () => {
  const code =
    "// eslint-disable-next-line local/tagged-disable -- ZKM-1778\n" +
    "// eslint-disable-next-line no-restricted-syntax\n" +
    "export let held = 1\n"
  assert.equal(disables(await lintAt("src/probe.ts", code), "untagged"), 1)
})

test("an inline config cannot turn the disable checks off", async () => {
  const code =
    '/* eslint "local/tagged-disable": "off" */\n' +
    "// eslint-disable-next-line no-restricted-syntax\n" +
    "export let held = 1\n"
  const messages = await lintAt("src/probe.ts", code)
  assert.equal(disables(messages, "untagged"), 1)
  assert.equal(disables(messages, "inline"), 1)
})

const touches = (messages) =>
  count(messages, "no-restricted-globals") + count(messages, "no-restricted-properties")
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

const HEADER = "local/storage-migration-header"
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
    return touches(result.messages)
  }
  assert.equal(await at("src/platform/storage/tabStash.ts"), 0)
  assert.equal(await at("src/dev/configDraft.ts"), 0)
  assert.equal(await at("src/features/foo.ts"), 1)
})

const TIMER = "local/timer-in-view"
test("a view or a file that defines a hook starts no timer or pace poll", async () => {
  for (const [file, code] of [
    ["src/View.tsx", "export const View = () => { setTimeout(() => {}, 1); return null }\n"],
    ["src/View.tsx", "export const View = () => { window.setInterval(() => {}, 1); return null }\n"],
    ["src/View.tsx", "export const View = (p: any) => { withTimeout(p, 1); return null }\n"],
    ["src/View.tsx", "export const View = () => { fetch('/', { signal: AbortSignal.timeout(1) }); return null }\n"],
    ["src/useTick.ts", "export const useTick = (pace: any) => pace.every(1, () => {})\n"],
    ["src/ticks.ts", "export function useTick(s: any) {\n  return s.pace.after(1, () => {})\n}\n"],
    ["scripts/fixture.tsx", "export const F = (p: any) => { p.pace.wait(1); return null }\n"],
  ])
    assert.equal(count(await lintAt(file, code), TIMER), 1, `${file}: ${code}`)
})

test("a helper under ui/ or in a component's folder starts no timer", async () => {
  const code = "export const later = () => setTimeout(() => {}, 1)\n"
  for (const file of [
    "src/ui/afterEvent.ts",
    "src/ui/flow/plan.ts",
    "src/features/Sheet/flow.ts",
    "src/features/Sheet/sheetFlow.ts",
    "src/features/Sheet/sheetTransition.ts",
  ])
    assert.equal(count(await lintAt(file, code), TIMER), 1, file)
})

test("framework-free code, a test and another object's every are no view timer", async () => {
  for (const [file, code] of [
    ["src/ticks.ts", "export const tick = (pace: any) => pace.every(1, () => {})\n"],
    ["src/ticks.ts", "export const later = () => setTimeout(() => {}, 1)\n"],
    ["src/View.tsx", "export const View = (xs: any) => { xs.every(Boolean); return null }\n"],
    ["test/view.test.tsx", "setTimeout(() => {}, 1)\n"],
    ["src/View.test.tsx", "setTimeout(() => {}, 1)\n"],
  ])
    assert.equal(count(await lintAt(file, code), TIMER), 0, `${file}: ${code}`)
})

test("a flow, a Task or engine code starts no timer or pace poll, but a timer owner may", async () => {
  const owned = new ESLint({
    cwd: import.meta.dirname,
    overrideConfigFile: true,
    overrideConfig: migrated({
      tsconfigRootDir: import.meta.dirname,
      debt: true,
      react: ["src/probe.ts"],
      timerFree: ["src/flows/**/*.ts"],
      timerOwners: ["src/flows/runtime/**"],
    }),
  })
  const at = async (file, code) => {
    const [result] = await owned.lintText(code, { filePath: `${import.meta.dirname}/${file}` })
    return count(result.messages, TIMER)
  }
  for (const code of [
    "export const later = () => setTimeout(() => {}, 1)\n",
    "export const tick = (pace: any) => pace.every(1, () => {})\n",
    "export const bounded = (p: any) => withTimeout(p, 1)\n",
    "export const bounded = () => deadline(1, () => new Error())\n",
    "export const read = (url: string) => fetch(url, { signal: AbortSignal.timeout(1) })\n",
  ]) {
    assert.equal(await at("src/flows/send/sendFlow.ts", code), 1, code)
    assert.equal(await at("src/flows/runtime/runtime.ts", code), 0, code)
    assert.equal(await at("src/ticks.ts", code), 0, code)
  }
  assert.equal(await at("test/flows/sendFlow.test.ts", "setTimeout(() => {}, 1)\n"), 0)
  for (const code of [
    "export const bounded = (p: any, signal: any) => within(p, 'send', { ms: 1, signal })\n",
    "export const step = (bound: any, p: any) => bound.within(p)\n",
    "export const both = (a: AbortSignal, b: AbortSignal) => AbortSignal.any([a, b])\n",
    "export const limit = (x: any) => x.timeout(1)\n",
  ])
    assert.equal(await at("src/flows/send/sendFlow.ts", code), 0, code)
})

const ERRORS = "local/error-codes"
test("a class that extends an error, the wallet's own included, is no wallet error", async () => {
  for (const code of [
    "export class PublishError extends Error {}\n",
    "export class Refused extends WalletError {}\n",
    "export const Busy = class extends DOMException {}\n",
    "export class Lost extends errors.TimeoutError {}\n",
  ])
    assert.equal(count(await lintAt("src/failure.ts", code), ERRORS, "class"), 1, code)
  assert.equal(count(await lintAt("src/store.ts", "export class Cache extends Map {}\n"), ERRORS), 0)
})

test("each read of an error's text is a hit, in any wallet source file", async () => {
  for (const [file, code] of [
    ["src/failure.ts", "export const f = (set: any) => { try { set(1) } catch (x) { set((x as any).message) } }\n"],
    ["src/failure.ts", "export const f = (p: Promise<void>, set: any) => p.catch((failure) => set(failure.message))\n"],
    ["src/failure.ts", "export const f = (p: Promise<void>, set: any) => p.then(() => {}, (r) => set(r.message))\n"],
    ["src/failure.ts", "export const f = (c: unknown) => (c as Error).message\n"],
    ["src/failure.ts", "export const f = () => new TypeError('x').message\n"],
    ["src/failure.ts", "export function f(failure: Error) {\n  return failure.message\n}\n"],
    ["src/failure.ts", "export const f = (thrown: unknown, set: any) => {\n  if (!(thrown instanceof Error)) return\n  set(thrown.message)\n}\n"],
    ["src/failure.ts", "export const f = (e: any) => e.details\n"],
    ["src/failure.ts", "export const f = (err: any) => err.shortMessage\n"],
    ["src/failure.ts", "export const f = (err: unknown) => {\n  const { message } = err as { message: string }\n  return message\n}\n"],
    ["src/failure.ts", "export const f = (set: any) => { try { set(1) } catch ({ message }) { set(message) } }\n"],
    ["src/failure.ts", "export const f = (p: Promise<void>, set: any) => p.catch(({ message }) => set(message))\n"],
    ["src/failure.ts", "export const f = (w: Worker, log: any) => { w.onerror = (event) => log(event.message) }\n"],
    ["src/failure.ts", "window.addEventListener(\"error\", (event) => console.log(event.message))\n"],
    ["src/failure.ts", "export const f = (describeError: any, e: unknown) => describeError(e).message\n"],
    ["src/View.tsx", "export const f = (x: unknown) => <p>{x instanceof Error ? x.message : null}</p>\n"],
    ["src/View.tsx", "export const V = (props: any) => <p title={props.error.message} />\n"],
    ["src/dev/ConfigModal.tsx", "export const V = (error: Error) => <p>{error.message}</p>\n"],
  ])
    assert.equal(count(await lintAt(file, code), ERRORS, "text"), 1, `${file}: ${code}`)
})

test("diagnosticText, a write, another field, a verdict's reason, copy and a test are no read of an error's text", async () => {
  for (const [file, code] of [
    ["src/failure.ts", "export const f = (e: unknown) => diagnosticText(e)\n"],
    ["src/failure.ts", "export const f = (e: Error) => {\n  e.message = 'x'\n}\n"],
    ["src/failure.ts", "export const f = (err: any) => {\n  const { code, cause } = err\n  return [code, cause, err.name, err.stack]\n}\n"],
    ["src/failure.ts", "export const f = (e: any, key: string) => e[key]\n"],
    ["src/failure.ts", "export const f = (verdict: any) => verdict.reason?.message\n"],
    ["src/View.tsx", "export const V = (notice: any) => <p>{notice.message}</p>\n"],
    ["src/failure.test.ts", "export const f = (e: Error) => e.message\n"],
    ["test/failure.test.ts", "export const f = (e: Error) => e.message\n"],
  ])
    assert.equal(count(await lintAt(file, code), ERRORS), 0, `${file}: ${code}`)
})

// A wallet package's path inside the test's own directory, as lint sees a file on disk.
const WALLET = "src/repo/packages/web-wallet/src"
test("a wallet source file's legacy channel is debt, reported at its first use", async () => {
  const code = 'export const a = 1\nwalletStorage.getItem("k")\nwalletStorage.setItem("k", "v")\n'
  const [result] = await eslint.lintText(code, { filePath: `${import.meta.dirname}/${WALLET}/features/x/store.ts` })
  const found = by(result.messages, "local/legacy-store")
  assert.deepEqual(
    found.map((m) => [m.line, m.message.includes("walletStorage")]),
    [[2, true]],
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
    assert.equal(count(await lintAt(file, code), "local/legacy-store"), 0, file)
})


test("page-time code reads no wall clock: no Date.now or performance.now call, default or fallback, and no new Date() or Date(); other code may", async () => {
  const timed = new ESLint({
    cwd: import.meta.dirname,
    overrideConfigFile: true,
    overrideConfig: migrated({
      tsconfigRootDir: import.meta.dirname,
      debt: true,
      react: ["src/probe.ts"],
      pageTime: ["src/engine/**"],
    }),
  })
  const clock = async (file, code) => {
    const [result] = await timed.lintText(code, { filePath: `${import.meta.dirname}/${file}` })
    return count(result.messages, "local/wall-clock")
  }
  for (const code of [
    "export const at = () => Date.now()\n",
    "export const make = (now = Date.now) => now\n",
    "export const read = (now?: () => number) => (now ?? Date.now)()\n",
    "export const lap = () => performance.now()\n",
    "export const make = (now = performance.now) => now\n",
    "export const today = () => new Date()\n",
    "export const stamp = () => Date()\n",
  ])
    assert.equal(await clock("src/engine/store.ts", code), 1, code)
  assert.equal(await clock("src/engine/store.ts", "export const at = (now: () => number) => now()\n"), 0)
  assert.equal(await clock("src/engine/store.ts", "export const origin = performance.timeOrigin\n"), 0)
  assert.equal(await clock("src/engine/store.ts", "export const day = (at: number) => new Date(at)\n"), 0)
  assert.equal(await clock("src/app/page.ts", "export const now = Date.now\n"), 0)
})

const listeners = async (file, code) => {
  const [result] = await eslint.lintText(code, { filePath: `${import.meta.dirname}/${file}` })
  return count(result.messages, "local/listener-set")
}
test("a listener set or a hand-written subscribe outside the Store primitive is debt", async () => {
  for (const code of [
    "export class A { private listeners = new Set<() => void>() }\n",
    "type Listener = (n: number) => void\nexport const make = () => new Set<Listener>()\n",
    "export const make = () => { const commitListeners = new Set(); return commitListeners }\n",
    "export const add = (slot: { listeners?: Set<unknown> }) => (slot.listeners ??= new Set())\n",
    "export const s = { get: () => 1, subscribe(listener: () => void) { return () => listener() } }\n",
    "export const s = { get: () => 1, subscribe: (listener: () => void) => () => listener() }\n",
    "export class S { subscribe(listener: () => void) { return () => listener() } }\n",
    "export class S { subscribe = (listener: () => void) => () => listener() }\n",
    "export const s = () => { const subscribe = (listener: () => void) => () => listener(); return { get: () => 1, subscribe } }\n",
    "export const s = () => { function subscribe(listener: () => void) { return () => listener() } return { subscribe } }\n",
    "export const make = () => { const callbacks: Set<() => void> = new Set(); return callbacks }\n",
    "export class A { private callbacks: Set<() => void> = new Set() }\n",
    'export const s = { "get": () => 1, "subscribe": (listener: () => void) => () => listener() }\n',
    'export const s = { "listeners": new Set() }\n',
  ])
    assert.equal(await listeners("src/probe.ts", code), 1, code)
  // Only the primitive's own files are exempt, not the whole Store folder.
  const legacy = "export const s = { subscribe(listener: () => void) { return () => listener() } }\n"
  assert.equal(await listeners("src/engine/store/legacyStore.ts", legacy), 1)
})

test("the Store and Query primitives, a set of values and a subscribe that takes no lone listener are no listener debt", async () => {
  const store = "export const s = { subscribe(listener: () => void) { return () => listener() } }\n"
  assert.equal(await listeners("src/engine/store/store.ts", `const l = new Set<() => void>()\n${store}`), 0)
  assert.equal(await listeners("src/engine/runtime/query.ts", "export const w = () => new Set<(ok: boolean) => void>()\n"), 0)
  for (const code of [
    "export const ids = () => new Set<string>()\n",
    "export const ids: Set<string> = new Set()\n",
    "export const flow = { subscribe(plan: string, onTxHash: (h: string) => void) { onTxHash(plan) } }\n",
    "export const forward = (f: (...a: unknown[]) => void) => ({ subscribe: (...args: unknown[]) => f(...args) })\n",
    "export const read = (s: { subscribe(l: () => void): () => void }) => s.subscribe(() => {})\n",
    "export class S { declare subscribe: (l: () => void) => () => void }\n",
    "export const wrap = (subscribe: (l: () => void) => () => void) => ({ subscribe })\n",
  ])
    assert.equal(await listeners("src/probe.ts", code), 0, code)
})
