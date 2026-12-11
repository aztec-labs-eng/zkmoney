import assert from "node:assert/strict"
import { test } from "node:test"
import { ESLint } from "eslint"
import { migrated } from "../index.mjs"

const linter = (options = {}) =>
  new ESLint({
    cwd: import.meta.dirname,
    overrideConfigFile: true,
    overrideConfig: [
      ...migrated({ tsconfigRootDir: import.meta.dirname, debt: true, ...options }),
      // The probe files sit in no tsconfig, so the type-aware rule is off.
      {
        files: ["src/**"],
        languageOptions: { parserOptions: { projectService: false } },
        rules: { "@typescript-eslint/no-floating-promises": "off" },
      },
    ],
  })
const defaults = linter({ react: ["src/**/*.ts", "src/**/*.tsx"] })
const reports = async (rule, file, code, eslint = defaults) => {
  const [result] = await eslint.lintText(code, { filePath: `${import.meta.dirname}/${file}` })
  return result.messages.filter((m) => m.ruleId === rule).length
}

const SYNC = "local/sync-selector"
test("an async Selector or Transition is reported, however it is declared", async () => {
  for (const code of [
    "export async function selectBalance(s: number) {\n  return s\n}\n",
    "export const selectBalance = async (s: number) => s\n",
    "const depositTransition = async function (s: number) {\n  return s\n}\nexport { depositTransition }\n",
    "export const store = { async selectRow(s: number) {\n  return s\n} }\n",
    "export class Flow {\n  signInTransition = async (s: number) => s\n}\n",
  ])
    assert.equal(await reports(SYNC, "src/a.ts", code), 1, code)
})

test("a synchronous Selector or Transition, and an async function of another name, pass", async () => {
  for (const code of [
    "export function selectBalance(s: number) {\n  return s\n}\n",
    "export const depositTransition = (s: number) => s\n",
    "export async function loadBalance(s: number) {\n  return s\n}\n",
    "export const selection = async (s: number) => s\n",
    "export async function transition(s: number) {\n  return s\n}\n",
  ])
    assert.equal(await reports(SYNC, "src/a.ts", code), 0, code)
})

const TAB = "local/cross-tab"
test("a reach across tabs is reported outside platform storage", async () => {
  for (const code of [
    'export const c = new BroadcastChannel("wallet")\n',
    'export const c = new window.BroadcastChannel("wallet")\n',
    'export const hold = (f: () => Promise<void>) => navigator.locks.request("a", f)\n',
    'export const hold = (f: () => Promise<void>) => window.navigator.locks.request("a", f)\n',
    'addEventListener("storage", () => undefined)\n',
    'window.addEventListener("storage", () => undefined)\n',
    "window.onstorage = () => undefined\n",
    "export const isStorage = (e: unknown) => e instanceof StorageEvent\n",
  ])
    assert.equal(await reports(TAB, "src/session/tabs.ts", code), 1, code)
})

test("platform storage holds the tab lock, and other events and fields named storage pass", async () => {
  const platform = linter({ react: ["src/**/*.ts"], platformStorage: ["src/platform/storage/**"] })
  const lock = 'export const hold = (f: () => Promise<void>) => navigator.locks.request("a", f)\n'
  assert.equal(await reports(TAB, "src/platform/storage/deviceLocks.ts", lock, platform), 0)
  assert.equal(await reports(TAB, "src/session/locks.ts", lock, platform), 1)
  for (const code of [
    'window.addEventListener("pagehide", () => undefined)\n',
    'export const reason = { ok: false, reason: "storage" }\n',
    "export const quota = () => navigator.storage.estimate()\n",
    "export const locks = (p: { locks: unknown }) => p.locks\n",
    'export const can = () => typeof navigator.locks?.request === "function"\n',
  ])
    assert.equal(await reports(TAB, "src/session/tabs.ts", code), 0, code)
})

const SNAPSHOT = "local/no-snapshot"
test("a snapshot matcher in a test is reported", async () => {
  for (const [file, code] of [
    ["test/a.test.ts", "expect(1).toMatchSnapshot()\n"],
    ["test/a.test.ts", 'expect(1).toMatchInlineSnapshot("1")\n'],
    ["test/a.test.ts", 'await expect(1).toMatchFileSnapshot("a.txt")\n'],
    ["test/a.test.ts", "expect(() => 1).toThrowErrorMatchingSnapshot()\n"],
    ["e2e/a.spec.ts", "expect.soft(1).not.toMatchSnapshot()\n"],
    ["src/a.test.ts", "expect(1).toMatchSnapshot()\n"],
  ])
    assert.equal(await reports(SNAPSHOT, file, code), 1, `${file}: ${code}`)
  assert.equal(await reports(SNAPSHOT, "test/a.test.ts", "expect(1).toEqual(1)\n"), 0)
})

const ARTIFACT = "local/static-artifact"
test("a static import of a contract artifact is reported; a dynamic or type import passes", async () => {
  for (const code of [
    'import ticket from "@obsidion/contracts/artifacts/target/golden_ticket/golden_ticket.json"\nexport { ticket }\n',
    'import { TokenContract } from "@aztec-labs/noir-contracts.js/Token"\nexport { TokenContract }\n',
    'export { TokenContract } from "@aztec-labs/noir-contracts.js/Token"\n',
    'import "@aztec-labs/noir-contracts.js/Token"\n',
  ])
    assert.equal(await reports(ARTIFACT, "src/a.ts", code), 1, code)
  for (const code of [
    'export const load = () => import("@obsidion/contracts/artifacts/target/golden_ticket/golden_ticket.json")\n',
    'import type { TokenContract } from "@aztec-labs/noir-contracts.js/Token"\nexport type T = TokenContract\n',
    'import { type TokenContract } from "@aztec-labs/noir-contracts.js/Token"\nexport type T = TokenContract\n',
    'import { getHardcodedArtifact } from "@obsidion/sdk"\nexport { getHardcodedArtifact }\n',
  ])
    assert.equal(await reports(ARTIFACT, "src/a.ts", code), 0, code)
})

const browser = async (file, code, eslint) =>
  (await reports("no-restricted-globals", file, code, eslint)) +
  (await reports("no-restricted-properties", file, code, eslint))
test("engine code reads no browser global, and still no storage unless it is storage-exempt", async () => {
  const engine = linter({
    engine: ["src/engine/**/*.ts"],
    react: ["src/react/**/*.ts"],
    storageBaseline: ["src/engine/legacy.ts"],
  })
  for (const code of [
    "export const w = () => window.innerWidth\n",
    "export const t = () => document.title\n",
    'export const k = () => localStorage.getItem("a")\n',
    "export const r = () => globalThis.requestAnimationFrame\n",
  ])
    assert.equal(await browser("src/engine/clock.ts", code, engine), 1, code)
  assert.equal(
    await browser(
      "src/engine/legacy.ts",
      'export const k = () => localStorage.getItem("a")\n',
      engine,
    ),
    0,
  )
  assert.equal(
    await browser("src/engine/legacy.ts", "export const t = () => document.title\n", engine),
    1,
  )
  assert.equal(
    await browser("src/react/useTitle.ts", "export const t = () => document.title\n", engine),
    0,
  )
})
