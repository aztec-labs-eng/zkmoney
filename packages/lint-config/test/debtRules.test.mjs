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
  ])
    assert.ok(effect(await lint(code)).length > 0, code)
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
