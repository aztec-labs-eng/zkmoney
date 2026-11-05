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
