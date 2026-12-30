import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { ESLint } from "eslint"
import { migrated } from "../index.mjs"

const linter = (cwd, options = {}) =>
  new ESLint({
    cwd,
    overrideConfigFile: true,
    overrideConfig: migrated({
      tsconfigRootDir: cwd,
      debt: true,
      react: ["src/probe.ts"],
      ...options,
    }),
  })
const defaults = linter(import.meta.dirname)
const reports = async (rule, file, code) => {
  const [result] = await defaults.lintText(code, { filePath: path.join(import.meta.dirname, file) })
  return result.messages.filter((m) => m.ruleId === rule).length
}

test("a ui/parts/ file that imports from session/ reads the Session, types included", async () => {
  for (const code of [
    'import { useSession } from "../../session/session"\nexport const a = useSession\n',
    'import type { Session } from "../../session/session"\nexport type S = Session\n',
    'export { walletChains } from "../../session/walletChains"\n',
    'export const load = () => import("../../session/account")\n',
    "export const load = () => import(`../../session/account`)\n",
    'export * from "../../session/walletChains"\n',
    'export type S = import("../../session/session").Session\n',
  ])
    assert.equal(await reports("local/ui-session", "src/ui/parts/Row.tsx", code), 1, code)
  const nested = 'import { useSession } from "../../../session/session"\nexport const a = useSession\n'
  assert.equal(await reports("local/ui-session", "src/ui/parts/x/Row.tsx", nested), 1)
})

test("session/ imports outside ui/parts/, and ui/parts/ imports of anything else, are allowed", async () => {
  const session =
    'import { useSession } from "../../session/session"\nexport const a = useSession\n'
  assert.equal(await reports("local/ui-session", "src/ui/x/Row.tsx", session), 0)
  assert.equal(await reports("local/ui-session", "src/ui/shell/Row.tsx", session), 0)
  const other =
    'import { fmt } from "../../copy/fmt"\nimport { a } from "./sessionRows"\nexport const b = [fmt, a]\n'
  assert.equal(await reports("local/ui-session", "src/ui/parts/Row.tsx", other), 0)
})

test("only the page's exits import the raw L1 channels", async () => {
  const code = (from) => `import { injectedWalletChannel } from "${from}"\nexport const a = injectedWalletChannel\n`
  const raw = code("../session/l1ExitChannels")
  assert.equal(await reports("local/l1-exits", "src/app/browserHost.ts", raw), 0)
  assert.equal(await reports("local/l1-exits", "src/app/other.ts", raw), 1)
  assert.equal(await reports("local/l1-exits", "src/ui/x/Sheet.tsx", code("../../session/l1ExitChannels")), 1)
})

test("an export named for tests is reported, whatever form the export takes", async () => {
  for (const code of [
    "export function resetForTests(): void {}\n",
    "export const seedForTests = () => undefined\n",
    "const reset = () => undefined\nexport { reset as resetForTests }\n",
    "export class DriverForTests {}\n",
    "export const { resetForTests } = { resetForTests: () => undefined }\n",
    'export * as storeForTests from "./store"\n',
    "export class Store {\n  static resetForTests(): void {}\n}\n",
  ])
    assert.equal(await reports("local/test-export", "src/a.ts", code), 1, code)
  const local = "function resetForTests(): void {}\nexport const forTestsOnly = resetForTests\n"
  assert.equal(await reports("local/test-export", "src/a.ts", local), 0)
})

test("a hook that returns JSX is reported, wherever in its body or a useMemo it builds it", async () => {
  for (const code of [
    "export function useBadge() {\n  return <span />\n}\n",
    "export const useBadge = () => <span />\n",
    "export const useBadge = (on: boolean) => (on ? <span /> : null)\n",
    "export function useBadge(on: boolean) {\n  return on && <></>\n}\n",
    "export function useBadge() {\n  return { badge: <span>{<b />}</span> }\n}\n",
    "export function useBadge() {\n  const badge = <span />\n  return [badge, 1] as const\n}\n",
    "export function useBadge() {\n  return useMemo(() => <span />, [])\n}\n",
  ])
    assert.equal(await reports("local/hook-jsx", "src/ui/useBadge.tsx", code), 1, code)
})

test("a component, or a hook that hands back a render function, returns no JSX from a hook", async () => {
  for (const code of [
    "export function Badge() {\n  return <span />\n}\n",
    "export function useBadge() {\n  const render = () => <span />\n  return render\n}\n",
    'export const useLabel = () => "label"\n',
  ])
    assert.equal(await reports("local/hook-jsx", "src/ui/useBadge.tsx", code), 0, code)
})

test("an index file under src/ is a barrel unless its package's exports name it", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "barrel-"))
  writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ exports: { ".": { source: "./src/index.ts" } } }),
  )
  t.after(() => rmSync(dir, { recursive: true }))
  const eslint = linter(dir)
  const code = 'export { a } from "./a"\n'
  const at = async (file, lint = eslint) => {
    const [result] = await lint.lintText(code, { filePath: path.join(dir, file) })
    return result.messages.filter((m) => m.ruleId === "local/barrel").length
  }
  assert.equal(await at("src/ui/index.ts"), 1)
  assert.equal(await at("src/ui/Row/index.tsx"), 1)
  assert.equal(await at("src/index.ts"), 0)
  assert.equal(await at("src/ui/rows.ts"), 0)
  assert.equal(await at("src/ui/index.ts", linter(dir, { allowBarrels: true })), 0)
})

test("text a component writes into its JSX is reported: a child, a copy attribute or a branch", async () => {
  const eslint = linter(import.meta.dirname, { views: ["src/**/*.tsx"] })
  const count = async (code) => {
    const [result] = await eslint.lintText(code, {
      filePath: path.join(import.meta.dirname, "src/ui/Row.tsx"),
    })
    return result.messages.filter((m) => m.ruleId === "local/view-copy").length
  }
  for (const code of [
    "export const A = () => <p>Send funds</p>\n",
    'export const A = () => <img alt="Logo" />\n',
    'export const A = () => <p>{"Send funds"}</p>\n',
    'export const A = ({ ok }: { ok: boolean }) => <p>{ok ? "Sent" : null}</p>\n',
    "export const A = ({ ok }: { ok: boolean }) => <p>{ok && `Sent`}</p>\n",
    'export const A = ({ t }: { t?: string }) => <input placeholder={t ?? "Amount"} />\n',
    'export const A = ({ t }: { t?: string }) => <p>{t || "Sent"}</p>\n',
    "export const A = () => <p>{`Send funds`}</p>\n",
    "export const A = () => <input title={`Amount`} />\n",
  ])
    assert.equal(await count(code), 1, code)
  for (const code of [
    "export const A = ({ copy }: { copy: { title: string } }) => <p>{copy.title}</p>\n",
    'export const A = () => <div className="row" />\n',
  ])
    assert.equal(await count(code), 0, code)
})

test("a test that asserts copy through a pattern is reported: a space, or a word matched in any case, under not too", async () => {
  const eslint = linter(import.meta.dirname, { tests: ["test/**/*.ts"], copyFreeTests: true })
  const count = async (code) => {
    const [result] = await eslint.lintText(code, {
      filePath: path.join(import.meta.dirname, "test/probe.test.ts"),
    })
    return result.messages.filter((m) => m.message.startsWith("Assert through the constant")).length
  }
  for (const code of [
    "expect(text).toMatch(/Send funds/)\n",
    "expect(word).not.toMatch(/prov|finali/i)\n",
    "expect(text).toMatch(/^proving/i)\n",
    "expect(text).not.toMatch(/\\b(minute|hour)\\b/i)\n",
    "expect(row).toHaveTextContent(/sent/i)\n",
    "expect(row).toEqual({ line: expect.stringMatching(/\\bfee\\b/i) })\n",
    "expect(row).toEqual(expect.not.stringMatching(/try again/i))\n",
  ])
    assert.equal(await count(code), 1, code)
  for (const code of [
    "expect(report).not.toMatch(/0xsecret|abab/)\n",
    "expect(report).not.toMatch(/rpc down|unknown provider/)\n",
    "expect(hash).toMatch(/^0x[0-9a-f]{64}$/i)\n",
    "expect(script).not.toMatch(/<\\/script|<!--/i)\n",
    "expect(link).toMatch(/\\/pay\\/current#/i)\n",
    "expect(kind).toEqual(expect.stringMatching(/^own(Code|Tag)$/))\n",
    "await expect(run).rejects.toThrow(/abort/i)\n",
  ])
    assert.equal(await count(code), 0, code)
})

test("a component that copyBaseline lists keeps its text, and no other rule reports the text", async () => {
  const eslint = linter(import.meta.dirname, {
    views: ["src/**/*.tsx"],
    copyBaseline: ["src/ui/Old.tsx"],
  })
  const rules = async (file) => {
    const code = "export const A = () => <p>Send funds</p>\n"
    const [result] = await eslint.lintText(code, { filePath: path.join(import.meta.dirname, file) })
    return result.messages.map((m) => m.ruleId)
  }
  assert.deepEqual(await rules("src/ui/Old.tsx"), [])
  assert.deepEqual(await rules("src/ui/New.tsx"), ["local/view-copy"])
})

test("copyBaseline switches off only local/view-copy, so a listed component keeps the other rules", async () => {
  const eslint = linter(import.meta.dirname, {
    views: ["src/**/*.tsx"],
    copyBaseline: ["src/ui/Old.tsx"],
  })
  const code = 'export const A = () => {\n  throw new Error("no")\n}\n'
  const [result] = await eslint.lintText(code, {
    filePath: path.join(import.meta.dirname, "src/ui/Old.tsx"),
  })
  assert.ok(result.messages.some((m) => m.ruleId === "no-restricted-syntax"))
})

test("framework-free code imports React only where hooks lists it, which keeps the engine list's other bans and gains the hook rules", async () => {
  const engine = ["src/flows/*.ts"]
  const eslint = new ESLint({
    cwd: import.meta.dirname,
    overrideConfigFile: true,
    overrideConfig: [
      ...migrated({ tsconfigRootDir: import.meta.dirname, engine, hooks: ["src/flows/use*.ts"] }),
      { files: engine, languageOptions: { parserOptions: { projectService: { allowDefaultProject: engine } } } },
    ],
  })
  const rules = async (file, code) => {
    const [result] = await eslint.lintText(code, { filePath: path.join(import.meta.dirname, file) })
    return result.messages.map((m) => m.ruleId)
  }
  const react = 'import { useMemo } from "react"\n\nexport const useProbe = () => useMemo(() => 1, [])\n'
  const emitter = 'import EventEmitter from "eventemitter3"\n\nexport const Probe = EventEmitter\n'
  const conditional =
    'import { useMemo } from "react"\n\nexport const useProbe = (on: boolean) => (on ? useMemo(() => 1, []) : 0)\n'
  assert.deepEqual(await rules("src/flows/probeTask.ts", react), ["no-restricted-imports"])
  assert.deepEqual(await rules("src/flows/useProbe.ts", react), [])
  assert.deepEqual(await rules("src/flows/useProbe.ts", emitter), ["no-restricted-imports"])
  assert.deepEqual(await rules("src/flows/useProbe.ts", conditional), ["react-hooks/rules-of-hooks"])
})

test("a test that reads its own package's source is reported once, however it builds the path", async () => {
  const count = async (code, file = "test/probe.test.ts", eslint = linter(import.meta.dirname)) => {
    const [result] = await eslint.lintText(code, { filePath: path.join(import.meta.dirname, file) })
    return result.messages.filter((m) => m.ruleId === "local/source-read").length
  }
  for (const code of [
    'readFileSync(new URL("../src/ui/shell.css", import.meta.url), "utf8")\n',
    "export const read = (f: string) => readFileSync(new URL(`../src/scan/${f}`, import.meta.url))\n",
    'export const SRC = fileURLToPath(new URL("../src/", import.meta.url))\n',
    'export const SRC = join(__dirname, "../src/")\n',
    'export const src = join(dirname(fileURLToPath(import.meta.url)), "../src")\n',
    'readFileSync("src/lib/analytics.ts", "utf8")\n',
    'const DIR = "src/lib"\nreaddirSync(DIR)\n',
    'await fs.promises.readFile(path.resolve(import.meta.dirname, "../src/a.ts"))\n',
    "readdirSync(`${import.meta.dirname}/../src`)\n",
    'import.meta.glob("/src/**/*.ts")\n',
    'import.meta.glob(["../src/a/*.ts"])\n',
    'globSync(["src/**/*.ts"])\n',
  ])
    assert.equal(await count(code), 1, code)
  assert.equal(await count('readFileSync(new URL("../../src/a.ts", import.meta.url))\n', "test/x/probe.test.ts"), 1)
  for (const code of [
    'readFileSync(new URL("../../auth-web/public/.well-known/webauthn", import.meta.url))\n',
    'readFileSync(new URL("../../../vendor/oxide/l1/Portal.sol", import.meta.url))\n',
    'readFileSync(join(__dirname, "fixtures/profile.json"))\n',
    'readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../test/fixtures/x.json"))\n',
    'readdirSync(new URL("../dist", import.meta.url))\n',
    'readFileSync("dist/index.js")\n',
    'import css from "../src/ui/shell.css?raw"\nimport { a } from "../src/a"\nexport const b = [css, a]\n',
    'export const p = new Promise((resolve) => resolve("src"))\n',
    'expect(file).toBe("src/a.ts")\n',
    "export const read = (f: string) => readFileSync(f)\n",
  ])
    assert.equal(await count(code), 0, code)
  // Source files may read their own folder; the rule covers only tests.
  assert.equal(await count('readFileSync("src/a.ts")\n', "src/probe.ts"), 0)
  // Only the wallet's packages, the ones with debt rules, hold their tests to it.
  const backend = linter(import.meta.dirname, { debt: false, tests: ["test/**/*.ts"] })
  assert.equal(await count('readFileSync("src/db/schema.sql")\n', "test/probe.test.ts", backend), 0)
})

test("a direct navigation or reload is reported where the page-exit rule is on", async () => {
  const eslint = new ESLint({
    cwd: import.meta.dirname,
    overrideConfigFile: true,
    overrideConfig: [
      ...migrated({ tsconfigRootDir: import.meta.dirname, react: ["src/probe.ts"] }),
      { files: ["src/**/*.ts"], rules: { "local/page-exit": "error" } },
    ],
  })
  const count = async (code) => {
    const [result] = await eslint.lintText(code, { filePath: path.join(import.meta.dirname, "src/probe.ts") })
    return result.messages.filter((m) => m.ruleId === "local/page-exit").length
  }
  for (const code of [
    'location.assign("/x")\n',
    'window.location.replace("/x")\n',
    "location.reload()\n",
    'window.location.href = "/x"\n',
    'window.location = "/x"\n',
    "export const reload = () => location.reload()\n",
  ])
    assert.equal(await count(code), 1, code)
  for (const code of [
    "export const url = location.href\n",
    'history.replace("/x")\n',
    'router.replace("/x")\n',
    'state.location = "/x"\n',
  ])
    assert.equal(await count(code), 0, code)
})
