import assert from "node:assert/strict"
import { test } from "node:test"
import {
  addedTo,
  augmentedModules,
  importSpecs,
  layoutFolders,
  leavesPlatform,
} from "./debt-check-layout.mjs"

const PREAMBLE = [
  "## Layout",
  "",
  "Each slice moves the code it converts.",
  "",
  "```",
  "app/        composition root: entry, routes, gates",
  "platform/   browser adapters only: storage/ (with storage/storageMigrations/), auth/, shims/",
  "features/<x>/   one folder per domain",
  "copy/  errors/  dev/",
  "```",
  "",
].join("\n")

test("the layout's folders are each line's first folder and the names on a line of folders alone", () => {
  assert.deepEqual([...layoutFolders(PREAMBLE)].sort(), [
    "app",
    "copy",
    "dev",
    "errors",
    "features",
    "platform",
  ])
  assert.deepEqual([...layoutFolders("## Layout\n\nno block\n")], [])
})

test("a closed folder takes no added file and no file moved in, but its files may move within it", () => {
  const closed = ["src/old/"]
  const rows = [
    "A\tsrc/old/new.ts",
    "A\tsrc/engine/new.ts",
    "R100\tsrc/engine/a.ts\tsrc/old/a.ts",
    "R087\tsrc/old/b.ts\tsrc/old/c/b.ts",
    "R100\tsrc/old/d.ts\tsrc/engine/d.ts",
    "M\tsrc/old/e.ts",
    "D\tsrc/old/f.ts",
  ]
  assert.deepEqual(addedTo(closed, rows), ["src/old/new.ts", "src/old/a.ts"])
})

test("a file's imports include type-only, multi-line, export-from, dynamic and side-effect ones", () => {
  const text = [
    'import type { InboxState } from "@obsidion/wallet-features/flows/contacts/inbox"',
    "import {",
    "  isUnresolved,",
    '} from "@obsidion/wallet-features/flows/requests/unresolvedPayment"',
    'export { tokenAmount } from "@obsidion/front-core"',
    'const lazy = () => import("../ui/PxeBoot")',
    "const later = () => import(`./lazy`)",
    'import "./polyfill"',
  ].join("\n")
  assert.deepEqual(importSpecs(text), [
    "@obsidion/wallet-features/flows/contacts/inbox",
    "@obsidion/wallet-features/flows/requests/unresolvedPayment",
    "@obsidion/front-core",
    "../ui/PxeBoot",
    "./lazy",
    "./polyfill",
  ])
})

test("platform/ may import only platform/ and packages other than wallet-features", () => {
  const roots = { src: "web/src", features: "wf/src" }
  const leaves = (target) => leavesPlatform(target, roots)
  assert.equal(leaves("web/src/platform/storage/keys.ts"), false)
  assert.equal(leaves("@obsidion/front-core"), false)
  assert.equal(leaves("web/src/config/env.ts"), true)
  assert.equal(leaves("wf/src/flows/contacts/inbox.ts"), true)
  assert.equal(leaves("wf/src/fmt.ts"), true)
})

test("a declare module names the module it augments, which no import scan sees", () => {
  const text = [
    'import type { BackupScreenDeps } from "./backupScreenDeps"',
    'declare module "@obsidion/wallet-features/flows/backupPasskey/backupScreen" {',
    "  interface BackupScreenParts {",
    "    deps: BackupScreenDeps",
    "  }",
    "}",
    "declare module '@obsidion/front-core/headless' {}",
  ].join("\n")
  assert.deepEqual(augmentedModules(text), [
    "@obsidion/wallet-features/flows/backupPasskey/backupScreen",
    "@obsidion/front-core/headless",
  ])
  assert.deepEqual(importSpecs(text), ["./backupScreenDeps"])
})
