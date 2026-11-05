import assert from "node:assert/strict"
import { test } from "node:test"
import { effectState, isEffectScope } from "./effectState.mjs"

test("counts effect calls, plain, qualified, renamed and spaced", () => {
  const text = [
    'import React, { useEffect, useLayoutEffect, useLayoutEffect as useBefore, useEffectEvent } from "react"',
    "useEffect(() => {}, [])",
    "React.useEffect(() => {})",
    "useLayoutEffect (() => {})",
    "useBefore(() => {})",
    "const onTick = useEffectEvent(() => {})",
  ].join("\n")
  assert.deepEqual(effectState(text), { effect: 4, state: 0 })
})

test("counts hooks renamed beside a default import, and names with `$`", () => {
  const text = [
    'import React, { useEffect as effect, useState as state$ } from "react"',
    "effect(() => {}, [])",
    "const [busy] = state$(false)",
  ].join("\n")
  assert.deepEqual(effectState(text), { effect: 1, state: 1 })
})

test("counts a useState named for async work, in any form", () => {
  const text = [
    'import React, { useState, useState as useLocal } from "react"',
    "const [busy, setBusy] = useState(false)",
    "const [claimError, setClaimError] = useState<string | undefined>()",
    "const [lookup, setLookup] = React.useState<Lookup>({ kind: 'idle' })",
    "const [result] = useLocal(null)",
    "const [",
    "  status,",
    "  setStatus,",
    "] = useState<Map<string, () => void>>(new Map())",
    "const [saving, setSaving] = useState(false) as [boolean, (next: boolean) => void]",
  ].join("\n")
  assert.deepEqual(effectState(text), { effect: 0, state: 6 })
})

test("counts hooks through a namespace import, the default export by name, and a let", () => {
  const text = [
    'import * as R from "react"',
    'import { default as Core } from "react"',
    "R.useEffect(() => {})",
    "R.useLayoutEffect(() => {})",
    "Core.useEffect(() => {})",
    "let [pending] = R.useState(0)",
  ].join("\n")
  assert.deepEqual(effectState(text), { effect: 3, state: 1 })
})

test("skips hooks React does not provide: unimported, another module's, type-only", () => {
  const text = [
    'import type { useEffect } from "react"',
    'import { useState } from "./state"',
    'import { useLayoutEffect } from "preact/hooks"',
    "useEffect(() => {})",
    "useLayoutEffect(() => {})",
    "other.useEffect(() => {})",
    "const [busy] = useState(false)",
  ].join("\n")
  assert.deepEqual(effectState(text), { effect: 0, state: 0 })
})

test("skips form input and open state, comments and strings", () => {
  const text = [
    'import { useMemo, useState } from "react"',
    "const [typed, setTyped] = useState('')",
    "const [open, setOpen] = useState(false)",
    "const [errorText] = useMemo(() => [''], [])",
    "// useEffect(() => {})",
    "const doc = 'useEffect(() => {}) and const [busy] = useState(false)'",
  ].join("\n")
  assert.deepEqual(effectState(text), { effect: 0, state: 0 })
})

test("reads web-wallet source outside dev/, not tests", () => {
  assert.equal(isEffectScope("packages/web-wallet/src/features/onboarding/OwnTagSheet.tsx"), true)
  for (const file of [
    "packages/web-wallet/src/dev/DemoPanel.tsx",
    "packages/front-core/src/hooks/useResource.ts",
    "packages/web-wallet/src/ui/Modal.test.tsx",
    "packages/web-wallet/test/support/render.tsx",
  ])
    assert.equal(isEffectScope(file), false, file)
})
