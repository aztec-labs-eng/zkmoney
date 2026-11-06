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
