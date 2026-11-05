import assert from "node:assert/strict"
import { test } from "node:test"
import { isSingletonScope, singletonReads } from "./pageSingletons.mjs"

test("counts calls and passed references through a static import and an alias", () => {
  const text = [
    "import {",
    "  getConfig,",
    "  getContractServiceOptions as options,",
    '} from "../../config/env"',
    'import { activeRollup } from "../rollupStorage"',
    "const a = getConfig().network",
    "return getConfig ()",
    "const deps = { config: getConfig, read: options }",
    "chainPricing(getConfig)",
    "openWalletStore(activeRollup())",
    "const merged = { ...getConfig(), network }",
  ].join("\n")
  assert.deepEqual(singletonReads(text), {
    getConfig: 5,
    getContractServiceOptions: 1,
    activeRollup: 1,
  })
})

test("counts reads through a namespace import and dynamic imports", () => {
  const text = [
    'import * as env from "../config/env"',
    'const tuples = await import("../../config/oxideTuple")',
    'const { pageWallet, getOxideTuple: tuple } = await import("../platform/wallet")',
    'const { getOxideTuple: read } = await import("../config/oxideTuple")',
    "read(config)",
    "env.getConfig(); env . getConfig()",
    "tuples.getOxideTuple(config); read(config)",
    ';(await import("./config/env")).getConfig()',
    "pageWallet()",
  ].join("\n")
  assert.deepEqual(singletonReads(text), { getConfig: 3, getOxideTuple: 3, pageWallet: 1 })
})

test("counts reads through a dynamic import's `.then`, not a member of its promise", () => {
  const text = [
    'import("../config/env").then((m) => m.getConfig())',
    'import("../config/env").then(({ getConfig: read }) => read())',
    'lazy(() => import("../config/env").then((m) => ({ default: m.getConfig })))',
    'import("../config/env").then((m, getConfig) => getConfig())',
    'import("../config/env").getConfig',
  ].join("\n")
  assert.deepEqual(singletonReads(text), { getConfig: 3 })
})

test("counts an instantiation expression, a class heritage and a JSX element once", () => {
  const text = [
    'import { getConfig } from "../config/env"',
    'import { useLiveSavingsApy, useLiveSavingsApy as Apy } from "../features/savings/savingsGateway"',
    "const typed = getConfig<string>",
    "class A extends mixin(getConfig()) implements Read {}",
    "const view = <Apy>hi</Apy>",
    "const intrinsic = <useLiveSavingsApy />",
  ].join("\n")
  assert.deepEqual(singletonReads(text, "view.tsx"), { getConfig: 2, useLiveSavingsApy: 1 })
})

test("counts bracket reads with a literal key, as dot reads", () => {
  const text = [
    'import * as env from "../config/env"',
    'ContractService["getInstance"]()',
    "Service[`getInstance`](storage)",
    "env[`getConfig`]()",
    "Service[key]()",
  ].join("\n")
  assert.deepEqual(singletonReads(text), { getInstance: 2, getConfig: 1 })
})

test("a body's var does not shadow a read in a parameter default", () => {
  const text = [
    'import { getConfig } from "../config/env"',
    "function f(config = getConfig()) {",
    "  var getConfig = other",
    "  return getConfig()",
    "}",
    "function g({ network = getConfig().network } = {}) {",
    "  var getConfig",
    "}",
    "const h = (read = getConfig) => {",
    "  var getConfig",
    "  return getConfig",
    "}",
  ].join("\n")
  assert.deepEqual(singletonReads(text), { getConfig: 3 })
})

test("counts reads through an alias with `$`", () => {
  const text = ['import { getConfig as cfg$ } from "../config/env"', "cfg$().network"].join("\n")
  assert.deepEqual(singletonReads(text), { getConfig: 1 })
})

test("counts reads through names destructured from a namespace", () => {
  const text = [
    'import * as env from "../config/env"',
    "const { getConfig } = env",
    'const tuples = await import("../config/oxideTuple")',
    "const { getOxideTuple: tuple, getPortalTuple } = tuples",
    "getConfig(); tuple(config)",
  ].join("\n")
  assert.deepEqual(singletonReads(text), { getConfig: 1, getOxideTuple: 1 })
})

test("skips a parameter or local binding that shadows the accessor", () => {
  const text = [
    'import { getConfig } from "../config/env"',
    'import { pageWallet } from "../platform/wallet"',
    "function read(getConfig: () => Config) {",
    "  return getConfig()",
    "}",
    "const pick = (a: Record<string, number>, getConfig?: Read): Config => getConfig?.()",
    "const one = getConfig => getConfig()",
    "export function useThing({ getConfig }: Deps) {",
    "  return getConfig()",
    "}",
    "function local() {",
    "  const getConfig = deps.read",
    "  return getConfig()",
    "}",
    "function inner() {",
    "  const { pageWallet: wallet, x } = deps",
    "  const { pageWallet } = deps",
    "  pageWallet()",
    "}",
    "const m = { run(getConfig) { return getConfig() } }",
    "if (getConfig) {",
    "}",
    "pageWallet(); getConfig()",
  ].join("\n")
  assert.deepEqual(singletonReads(text), { getConfig: 2, pageWallet: 1 })
})

test("a loop binding shadows the accessor inside its loop only", () => {
  const text = [
    'import { getConfig } from "../config/env"',
    "function run(readers) {",
    "  getConfig()",
    "  for (let getConfig of readers) {",
    "    getConfig()",
    "  }",
    "  for (const getConfig in readers) getConfig()",
    "  for (let getConfig = readers[0]; getConfig; getConfig = next()) getConfig()",
    "  getConfig()",
    "}",
  ].join("\n")
  assert.deepEqual(singletonReads(text), { getConfig: 2 })
})

test("skips function, class, catch and nested-pattern shadows, in their scope only", () => {
  const text = [
    'import { getConfig } from "../config/env"',
    "function hoisted() {",
    "  getConfig()",
    "  function getConfig() {}",
    "}",
    "function byClass() {",
    "  class getConfig {}",
    "  return new getConfig()",
    "}",
    "const Named = class getConfig { read() { return getConfig } }",
    "try {",
    "  run()",
    "} catch (getConfig) {",
    "  getConfig()",
    "}",
    "function nested({ deps: { getConfig } }, [[read]]) {",
    "  return getConfig()",
    "}",
    "function hoistedVar() {",
    "  getConfig()",
    "  if (ready) { var getConfig = other }",
    "}",
    "function blockScoped() {",
    "  { const getConfig = other }",
    "  return getConfig()",
    "}",
    "getConfig()",
  ].join("\n")
  assert.deepEqual(singletonReads(text), { getConfig: 2 })
})

test("a shadowed namespace reads nothing", () => {
  const text = [
    'import * as env from "../config/env"',
    "function member(env) {",
    "  return env.getConfig()",
    "}",
    "function destructured(env) {",
    "  const { getConfig } = env",
    "  return getConfig()",
    "}",
    "function local() {",
    "  const env = other",
    "  env.getConfig()",
    "}",
    "env.getConfig()",
    'env["getConfig"]()',
  ].join("\n")
  assert.deepEqual(singletonReads(text), { getConfig: 2 })
})

test("counts a shorthand property and a typeof check, not a type or a label", () => {
  const text = [
    'import { getConfig } from "../config/env"',
    "const deps = { getConfig }",
    'if (typeof getConfig === "function") run()',
    "type Read = typeof getConfig",
    "interface Deps { getConfig: Read }",
    "getConfig: for (;;) break getConfig",
  ].join("\n")
  assert.deepEqual(singletonReads(text), { getConfig: 2 })
})

test("counts accessors through the package, a barrel, the module and a default import", () => {
  const text = [
    'import { useContractServiceContext } from "@obsidion/front-core"',
    'import { getActiveGenerationNode as node } from "../core"',
    'import { getNodeApiKey } from "./nodeApiKey"',
    'import Fee, { useActiveWithdrawalFee } from "../withdraw/withdrawalFee"',
    "useContractServiceContext(); node(); getNodeApiKey(); useActiveWithdrawalFee()",
  ].join("\n")
  assert.deepEqual(singletonReads(text), {
    useContractServiceContext: 1,
    getActiveGenerationNode: 1,
    getNodeApiKey: 1,
    useActiveWithdrawalFee: 1,
  })
})

test("counts every getInstance read, whatever holds the class", () => {
  const text = [
    'import { ContractService as Service } from "@obsidion/sdk"',
    "Service.getInstance().getOxideClient()",
    "const s = singleton.getInstance(storage, node)",
    "class Foo {",
    "  static getInstance() {}",
    "}",
    'type Seam = Pick<typeof Service, "getInstance">',
  ].join("\n")
  assert.deepEqual(singletonReads(text), { getInstance: 2 })
})

test("the exporting module counts its own uses, not its declaration", () => {
  const text = [
    "export function getConfig(): WebWalletConfig {",
    "  return cached",
    "}",
    "export async function oxideEnvFor(config) {",
    "  return getOxideTuple(config)",
    "}",
    "export function getOxideTuple(config) {}",
  ].join("\n")
  assert.deepEqual(singletonReads(text), { getOxideTuple: 1 })
})

test("ignores types, members, keys, comments, strings and another module's name", () => {
  const text = [
    'import type { getConfig } from "../config/env"',
    'import { pageWallet } from "../features/x/pageWallet"',
    'import { getConfig as other } from "../dev/demoConfig"',
    "let config: ReturnType<typeof getConfig>",
    "pageWallet(); other(); deps.getConfig(); const o = { getConfig: 1 }",
    "// getConfig()",
    'const s = "getConfig()"',
  ].join("\n")
  assert.deepEqual(singletonReads(text), {})
})

test("reads wallet, front-core and passkey-web source and the wallet's scripts", () => {
  for (const file of [
    "packages/web-wallet/src/app/sessionDeps.ts",
    "packages/web-wallet/scripts/ui-capture/fixtures/seed.ts",
    "packages/front-core/src/tee/teeSignerSource.ts",
    "packages/passkey-web/src/gate.ts",
  ])
    assert.equal(isSingletonScope(file), true, file)
  for (const file of [
    "packages/web-wallet/src/app/sessionDeps.test.ts",
    "packages/web-wallet/scripts/ui-capture/test/plan.test.ts",
    "packages/web-wallet/test/support/session.ts",
    "packages/sdk/src/index.ts",
  ])
    assert.equal(isSingletonScope(file), false, file)
})
