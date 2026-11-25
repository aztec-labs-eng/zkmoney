import path from "node:path"
import { ESLint } from "eslint"
import { beforeAll, describe, expect, it } from "vitest"

// The package's own lint config over fixture files that exist only in memory, under src/demo/ and
// src/flows/demo/. The project service gives them the package's tsconfig, as it does the files on
// disk.
const root = path.resolve(import.meta.dirname, "..")
const FIXTURES = ["src/demo/*.ts", "src/demo/*.tsx", "src/flows/demo/*.ts", "src/flows/demo/*.tsx"]
const eslint = new ESLint({
  cwd: root,
  overrideConfig: {
    files: FIXTURES,
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: FIXTURES, defaultProject: "tsconfig.json" },
      },
    },
  },
})

async function rulesFor(file: string, code: string) {
  const [result] = await eslint.lintText(code, { filePath: path.join(root, file) })
  return result?.messages.map((message) => message.ruleId) ?? []
}

// The parser and the project service load once, before the first case.
beforeAll(() => rulesFor("src/demo/selectDemo.ts", "export {}\n"), 60_000)

const IMPORT = "@typescript-eslint/no-restricted-imports"
const GLOBAL = "no-restricted-globals"
const DYNAMIC = "features/no-restricted-dynamic-imports"

describe("wallet-features lint", () => {
  it.each([
    ["react", 'import { useState } from "react"\n\nexport const hook = useState\n'],
    [
      "react-dom",
      'import { createRoot } from "react-dom/client"\n\nexport const root = createRoot\n',
    ],
    ["react-native", 'import { Platform } from "react-native"\n\nexport const os = Platform.OS\n'],
    [
      "a React Native library",
      'import { Svg } from "react-native-svg"\n\nexport const svg = Svg\n',
    ],
    [
      "the web design system",
      'import { Button } from "@obsidion/web-ds"\n\nexport const button = Button\n',
    ],
    [
      "front-core's root",
      'import { memoryStore } from "@obsidion/front-core"\n\nexport const store = memoryStore\n',
    ],
    [
      "front-core's ./react",
      'import { useStore } from "@obsidion/front-core/react"\n\nexport const hook = useStore\n',
    ],
    [
      "front-core's ./assets",
      'import * as assets from "@obsidion/front-core/assets"\n\nexport const all = assets\n',
    ],
    [
      "its own package name",
      'import { selectOther } from "@obsidion/wallet-features/demo/selectOther"\n\nexport const other = selectOther\n',
    ],
    [
      "a barrel by its index",
      'import { selectOther } from "./other/index"\n\nexport const other = selectOther\n',
    ],
    [
      "a barrel by its folder",
      'import { selectOther } from ".."\n\nexport const other = selectOther\n',
    ],
  ])("rejects an import of %s", async (_, code) => {
    expect(await rulesFor("src/demo/selectDemo.ts", code)).toContain(IMPORT)
  })

  it.each([
    [
      "front-core's ./headless",
      'import { memoryStore } from "@obsidion/front-core/headless"\n\nexport const store = memoryStore\n',
    ],
    [
      "the SDK",
      'import { PaylinkService } from "@obsidion/sdk"\n\nexport const service = PaylinkService\n',
    ],
    [
      "src/flows/",
      'import { sessionTasks } from "../flows/sessionTasks"\n\nexport const tasks = sessionTasks\n',
    ],
    ["viem", 'import { formatUnits } from "viem"\n\nexport const format = formatUnits\n'],
    [
      "a viem subpath",
      'import { normalize } from "viem/ens"\n\nexport const normalizeName = normalize\n',
    ],
  ])("rejects a value import of %s outside src/flows/", async (_, code) => {
    expect(await rulesFor("src/demo/selectDemo.ts", code)).toContain(IMPORT)
  })

  it.each([
    [
      "front-core's ./headless",
      'import type { ReadonlyStore } from "@obsidion/front-core/headless"\n\nexport type Store = ReadonlyStore<number>\n',
    ],
    [
      "the SDK",
      'import type { PaylinkService } from "@obsidion/sdk"\n\nexport type Service = PaylinkService\n',
    ],
    [
      "src/flows/",
      'import type { FrontWork } from "../flows/sessionTasks"\n\nexport type Work = FrontWork\n',
    ],
    ["viem", 'import type { Address } from "viem"\n\nexport type Payee = Address\n'],
  ])("accepts a type import of %s outside src/flows/", async (_, code) => {
    expect(await rulesFor("src/demo/selectDemo.ts", code)).toEqual([])
  })

  it("still rejects a type import of front-core's root outside src/flows/", async () => {
    const code =
      'import type { ReadonlyStore } from "@obsidion/front-core"\n\nexport type Store = ReadonlyStore<number>\n'
    expect(await rulesFor("src/demo/selectDemo.ts", code)).toContain(IMPORT)
  })

  it("accepts a value import of front-core's ./headless, the SDK and viem in src/flows/", async () => {
    const code = [
      'import { memoryStore } from "@obsidion/front-core/headless"',
      'import { PaylinkService } from "@obsidion/sdk"',
      'import { formatUnits } from "viem"',
      "",
      "export const parts = { memoryStore, PaylinkService, formatUnits }",
      "",
    ].join("\n")
    expect(await rulesFor("src/flows/demo/demoTask.ts", code)).toEqual([])
  })

  it("rejects an import of front-core's root in src/flows/", async () => {
    const code =
      'import { memoryStore } from "@obsidion/front-core"\n\nexport const store = memoryStore\n'
    expect(await rulesFor("src/flows/demo/demoTask.ts", code)).toContain(IMPORT)
  })

  it.each([
    ["react", 'import { useMemo } from "react"\n\nexport const memo = useMemo\n'],
    [
      "front-core's ./react",
      'import { useStore } from "@obsidion/front-core/react"\n\nexport const read = useStore\n',
    ],
  ])("rejects an import of %s in a flow or a Task, which is not a hook file", async (_, code) => {
    expect(await rulesFor("src/flows/demo/demoTask.ts", code)).toContain(IMPORT)
  })

  it("rejects a dynamic import of react in a flow or a Task", async () => {
    const code = 'export const load = () => import("react")\n'
    expect(await rulesFor("src/flows/demo/demoTask.ts", code)).toContain(DYNAMIC)
  })

  it("accepts a hook over react and front-core's ./react in a hook file in src/flows/", async () => {
    const code = [
      'import type { Session } from "@obsidion/front-core/headless"',
      'import { useStore } from "@obsidion/front-core/react"',
      'import { useMemo } from "react"',
      "",
      'export function useDemo({ page }: Pick<Session, "page">): number {',
      "  const now = useStore(page.savingsEstimateClock)",
      "  return useMemo(() => now + 1, [now])",
      "}",
      "",
    ].join("\n")
    expect(await rulesFor("src/flows/demo/useDemo.ts", code)).toEqual([])
  })

  it.each([
    [
      "react-dom",
      'import { createRoot } from "react-dom/client"\n\nexport const root = createRoot\n',
    ],
    ["react-native", 'import { Platform } from "react-native"\n\nexport const os = Platform.OS\n'],
    [
      "the web design system",
      'import { Button } from "@obsidion/web-ds"\n\nexport const button = Button\n',
    ],
    [
      "front-core's ./assets",
      'import * as assets from "@obsidion/front-core/assets"\n\nexport const all = assets\n',
    ],
  ])("rejects an import of %s in src/flows/", async (_, code) => {
    expect(await rulesFor("src/flows/demo/useDemo.ts", code)).toContain(IMPORT)
  })

  it("rejects JSX and a browser global in src/flows/", async () => {
    expect(
      await rulesFor("src/flows/demo/Demo.tsx", "export const Demo = () => <div />\n"),
    ).toContain("features/no-jsx")
    const global = "export const useWidth = () => window.innerWidth\n"
    expect(await rulesFor("src/flows/demo/useWidth.ts", global)).toContain(GLOBAL)
  })

  it("rejects a Selector that runs a hook from src/flows/", async () => {
    const code =
      'import { useDemo } from "../flows/demo/useDemo"\n\nexport const selectDemo = () => useDemo\n'
    expect(await rulesFor("src/demo/selectDemo.ts", code)).toContain(IMPORT)
  })

  it.each([
    ["front-core's ./react", 'export const load = () => import("@obsidion/front-core/react")\n'],
    ["react", 'export const load = () => import("react")\n'],
    ["react, named by a template literal", "export const load = () => import(`react`)\n"],
    ["a barrel", 'export const load = () => import("./other/index")\n'],
    [
      "front-core's root as a type",
      'export type Store = import("@obsidion/front-core").ReadonlyStore<number>\n',
    ],
  ])("rejects a dynamic import of %s", async (_, code) => {
    expect(await rulesFor("src/demo/selectDemo.ts", code)).toContain(DYNAMIC)
  })

  it.each([
    [
      "front-core's ./headless",
      'export const load = () => import("@obsidion/front-core/headless")\n',
    ],
    ["the SDK", 'export const load = () => import("@obsidion/sdk")\n'],
    ["viem", 'export const load = () => import("viem")\n'],
  ])("rejects a dynamic import of %s outside src/flows/", async (_, code) => {
    expect(await rulesFor("src/demo/selectDemo.ts", code)).toContain(DYNAMIC)
  })

  it("accepts the SDK as an import() type outside src/flows/", async () => {
    const code = 'export type Service = import("@obsidion/sdk").PaylinkService\n'
    expect(await rulesFor("src/demo/selectDemo.ts", code)).toEqual([])
  })

  it("accepts a dynamic import of front-core's ./headless in src/flows/", async () => {
    const code = 'export const load = () => import("@obsidion/front-core/headless")\n'
    expect(await rulesFor("src/flows/demo/demoTask.ts", code)).toEqual([])
  })

  it.each([
    ["window", "export const width = () => window.innerWidth\n"],
    ["document", "export const title = () => document.title\n"],
    ["localStorage", 'export const theme = () => localStorage.getItem("theme")\n'],
    ["navigator", "export const online = () => navigator.onLine\n"],
    ["a feature check", 'export const browser = () => typeof window !== "undefined"\n'],
  ])("rejects the browser global %s", async (_, code) => {
    expect(await rulesFor("src/demo/selectDemo.ts", code)).toContain(GLOBAL)
  })

  it("rejects a browser global read through globalThis", async () => {
    const code = "export const title = () => globalThis.document.title\n"
    expect(await rulesFor("src/demo/selectDemo.ts", code)).toContain("no-restricted-properties")
  })

  it("rejects JSX", async () => {
    const code = "export const Demo = () => <div />\n"
    expect(await rulesFor("src/demo/Demo.tsx", code)).toContain("features/no-jsx")
  })

  it.each([
    ["a module", 'import { fmt } from "../fmt"\n\nexport default { sent: fmt } as const\n'],
    [
      "a type",
      'import type { Code } from "./codes"\n\nexport default { sent: "Sent" } satisfies Record<Code, string>\n',
    ],
    ["a re-export", 'export { default } from "../shared.copy"\n'],
  ])("rejects a copy file that imports %s", async (_, code) => {
    expect(await rulesFor("src/demo/demo.copy.ts", code)).toContain("features/copy-imports-nothing")
  })

  it.each([
    ["a file named index", "src/demo/index.ts", "export const demo = 1\n"],
    [
      "a re-export of names",
      "src/demo/selectDemo.ts",
      'export { selectOther } from "./selectOther"\n',
    ],
    ["a re-export of a module", "src/demo/selectDemo.ts", 'export * from "./selectOther"\n'],
  ])("rejects %s", async (_, file, code) => {
    expect(await rulesFor(file, code)).toContain("features/no-barrel")
  })

  it("accepts a Selector over its domain's files and front-core's ./headless", async () => {
    const code = [
      'import type { ReadonlyStore } from "@obsidion/front-core/headless"',
      'import { selectOther } from "./selectOther"',
      "",
      "export function selectDemo(store: ReadonlyStore<number>, now: number) {",
      "  return { other: selectOther(now), store }",
      "}",
      "",
    ].join("\n")
    expect(await rulesFor("src/demo/selectDemo.ts", code)).toEqual([])
  })

  it("accepts a copy file that holds only words", async () => {
    const code = 'export default {\n  sent: "Sent",\n} as const\n'
    expect(await rulesFor("src/demo/demo.copy.ts", code)).toEqual([])
  })
})
