import assert from "node:assert/strict"
import { test } from "node:test"
import { isModuleScope, moduleDecls } from "./moduleState.mjs"

test("counts top-level lets, not a let inside a function", () => {
  const text = [
    "let cached: Promise<Tuple> | undefined",
    "export let since = 0",
    "var legacy",
    "let a, b",
    "let first = 1, second: Map<string, number> = new Map()",
    "let { x, y } = load()",
    "let cachedMap!: Map<string, number>",
    "let one = 1,",
    "  two = 2",
    "function f() {",
    "  let local = 1",
    "}",
  ].join("\n")
  assert.deepEqual(moduleDecls(text), [
    "cached",
    "since",
    "legacy",
    "a",
    "b",
    "first",
    "second",
    "{x,y}",
    "cachedMap",
    "one",
    "two",
  ])
})

test("counts a const holding a new object or a store, with or without types", () => {
  const text = [
    "const inFlight = new Map<string, Promise<WithdrawalRecord>>()",
    "export const listeners = new Set<() => void>()",
    "const typed: Map<string, (x: number) => void> = new Map()",
    "const prefetchedOffer = createExternalState<{ offer: Offer | null } | undefined>(",
    "  undefined,",
    ")",
    "const gate = memoryStore<{ userFlows: number }>({ userFlows: 0 })",
    "const plain = memoryStore(0)",
    "const records = persistentStore(db, spec)",
    "const wrapped =",
    "  new Map<string, number>()",
  ].join("\n")
  assert.deepEqual(moduleDecls(text), [
    "inFlight",
    "listeners",
    "typed",
    "prefetchedOffer",
    "gate",
    "plain",
    "records",
    "wrapped",
  ])
})

test("checks every name of a const, not only the first", () => {
  const text = [
    "const seed = 0, inFlight = new Map()",
    "const existing = new Map<string, number>(), added = new Set()",
    "const a = { b: 1, c: 2 }, d = memoryStore<{ e: number, f: number }>({ e: 0, f: 0 })",
  ].join("\n")
  assert.deepEqual(moduleDecls(text), ["inFlight", "existing", "added", "d"])
})

test("counts a SCREAMING_CASE collection or store, and skips other SCREAMING_CASE constants", () => {
  const text = [
    "const FENCED = new Set<Event>(['claimed'])",
    "const BY_KEY = new WeakMap<object, number>(), SEEN = new WeakSet()",
    "const NONE: ReadonlyStore<number> = memoryStore(0)",
    "const OFFER = createExternalState(undefined)",
    "const RECORDS = persistentStore(db, spec)",
    "const ZERO = new Fr(0)",
    "const RETRY = { baseMs: 4_000 }",
    "const read = () => new Map()",
    "const derivedTotal = derived([a], sum)",
  ].join("\n")
  assert.deepEqual(moduleDecls(text), ["FENCED", "BY_KEY", "SEEN", "NONE", "OFFER", "RECORDS"])
})

test("reads a comparison as an expression, not a type argument", () => {
  const text = [
    "let ready = count<limit",
    "const cache = new Map(items.filter(item => item.count<limit))",
    "const wrapped = (new Set<string>()) as ReadonlySet<string>",
    "const NOTHING = memoryStore<number | undefined>(undefined).readonly",
    "const total = count < limit ? derived([a], sum) : other",
  ].join("\n")
  assert.deepEqual(moduleDecls(text), ["ready", "cache", "wrapped", "NOTHING"])
})

test("counts a literal the module writes to, and skips one it only reads", () => {
  const text = [
    "const flows = []",
    "const memory: { id?: string } = {}",
    "const order = [3, 1, 2]",
    "const table = { a: 1 }",
    "const removed = { a: 1 }",
    "const merged = {}",
    "const counter = { n: 0 }",
    "const nested = { list: [] as number[] }",
    "const FROZEN = [1, 2]",
    "const untouched = { a: 1 }",
    "const shadowed = []",
    "function f() { flows.push(1) }",
    'memory.id = "x"',
    "order.sort()",
    'table["b"] = 2',
    "delete removed.a",
    "Object.assign(merged, { a: 1 })",
    "counter.n++",
    "nested.list.splice(0, 1)",
    "FROZEN.slice()",
    "const sum = untouched.a + 1",
    "function g(shadowed) { shadowed.push(1) }",
    "function h() { const shadowed = []; shadowed.push(1) }",
    "for (const shadowed of lists) shadowed.push(1)",
  ].join("\n")
  assert.deepEqual(moduleDecls(text), [
    "flows",
    "memory",
    "order",
    "table",
    "removed",
    "merged",
    "counter",
    "nested",
  ])
})

test("counts a literal holding a collection or a store at any depth, not inside a function", () => {
  const text = [
    "const NONE = { view: memoryStore(0).readonly, live: 1 }",
    "const NO_UPGRADES = { recipients: new Set<string>(), count: 0 }",
    "const deep = [{ inner: { byKey: new WeakMap() } }]",
    "const factory = { make: () => new Map() }",
    'const PLAIN = { a: [1, 2], b: { c: "x" } }',
  ].join("\n")
  assert.deepEqual(moduleDecls(text), ["NONE", "NO_UPGRADES", "deep"])
})

test("counts a page-wide global assigned state, by its const or its target", () => {
  const text = [
    "const store: StoreState = ((globalThis as { [K]?: StoreState })[STORE_STATE] ??= {",
    "  generation: 0,",
    "  committed: new Map(),",
    "  pending: [],",
    "})",
    "globalThis.__cache ??= new Map()",
    ";(globalThis as Holder).registry = { byId: new Set() }",
    "globalThis.flag = true",
    "globalThis[KEY] = { a: 1 }",
    "function later() { globalThis.inner = new Map() }",
    "const state = ((globalThis as Holder)[PARTITION] ??= {})",
    "const read = ((globalThis as Holder)[OTHER] ??= {})",
    "export function setVersion(v: string) { state.version = v }",
  ].join("\n")
  assert.deepEqual(moduleDecls(text), [
    "store",
    "globalThis.__cache",
    "globalThis.registry",
    "state",
  ])
})

test("counts a chain on a collection or a store, not one ending in a plain value", () => {
  const text = [
    'const cache = new Map().set("seed", 1)',
    'const tags = new Set<string>().add("a").add("b")',
    "const STORE = memoryStore(0).readonly",
    'const has = new Set(["a"]).has(x)',
    "const size = new Map(entries).size",
    "const first = memoryStore(0).get()",
    "const now = new Date().getTime()",
    "const field = memoryStore({ a: 1 }).get().a",
    "const entry = new Map(entries).get(key)!.x",
    "const UNIQUE = [...new Set(items)]",
    "const counted = { n: new Set(items).size }",
  ].join("\n")
  assert.deepEqual(moduleDecls(text), ["cache", "tags", "STORE"])
})

test("skips a value read off a new object or a store", () => {
  const text = [
    "const now = new Date().getTime()",
    "const debug = new URLSearchParams(location.search).get('debug')",
    "const first = memoryStore(0).get()",
  ].join("\n")
  assert.deepEqual(moduleDecls(text), [])
})

test("skips a let in a top-level block, an ambient let and a class's own instance field", () => {
  const text = [
    "if (ready) {",
    "  let inBlock = 1",
    "}",
    "declare let injected: string",
    "class Box {",
    "  instance = 1",
    "  static instanceCount = 0",
    "}",
  ].join("\n")
  assert.deepEqual(moduleDecls(text), [])
})

test("counts a static field the module reassigns or writes into, not one it only reads", () => {
  const text = [
    "export class WalletSyncCoordinator {",
    "  private static session: Session | null = null",
    "  private static pending: Pending | null = null",
    "  static readonly LIMIT = 3",
    "  static #count = 0",
    "  static seen: string[] = []",
    "  static cache = new Map<string, number>()",
    "  static plain = { a: 1 }",
    "  static refresh() {",
    "    WalletSyncCoordinator.pending ??= request()",
    "    return WalletSyncCoordinator.pending.promise",
    "  }",
    "  static bump() {",
    "    const run = () => this.#count++",
    "    run()",
    "  }",
    "  static track(id: string) {",
    "    this.seen.push(id)",
    "    WalletSyncCoordinator.cache.set(id, 1)",
    "    return WalletSyncCoordinator.LIMIT + WalletSyncCoordinator.plain.a",
    "  }",
    "  link(session: Session) {",
    "    WalletSyncCoordinator.session = session",
    "  }",
    "}",
    "class Other {",
    "  static flag = false",
    "  static removed = { a: 1 }",
    "  static unrelated = 0",
    "  read() { return Other.unrelated }",
    "}",
    "Other.flag = true",
    "delete Other.removed.a",
    "WalletSyncCoordinator.prototype.unrelated = 1",
  ].join("\n")
  assert.deepEqual(moduleDecls(text), [
    "WalletSyncCoordinator.session",
    "WalletSyncCoordinator.pending",
    "WalletSyncCoordinator.count",
    "WalletSyncCoordinator.seen",
    "WalletSyncCoordinator.cache",
    "Other.flag",
    "Other.removed",
  ])
})

test("counts a static instance in any modifier order, named by its class", () => {
  const text = [
    "export class Driver {",
    "  private static instance: Driver | null = null",
    "}",
    "class Activity {",
    "  static readonly instances = new WeakMap<object, Activity>()",
    "  static create() {}",
    "}",
  ].join("\n")
  assert.deepEqual(moduleDecls(text), ["Driver.instance", "Activity.instances"])
})

test("ignores declarations in comments and strings", () => {
  const text = [
    "// let commented = 1",
    "/*",
    "let blocked = new Map()",
    "*/",
    "const sql = `",
    "let inTemplate = 1",
    "`",
  ].join("\n")
  assert.deepEqual(moduleDecls(text), [])
})

test("reads front-core and web-wallet source, not tests or the excluded directories", () => {
  for (const file of [
    "packages/web-wallet/src/features/paylink/paylinkExit.ts",
    "packages/front-core/src/engine/withdrawalTracker.ts",
    "packages/web-wallet/src/ui/Modal.tsx",
  ])
    assert.equal(isModuleScope(file), true, file)
  for (const file of [
    "packages/passkey-web/src/gate.ts",
    "packages/web-wallet/src/dev/seedDemo.ts",
    "packages/web-wallet/src/profiling/profiler.ts",
    "packages/web-wallet/src/platform/storage/storageMigrations/oldLocalStorage.ts",
    "packages/front-core/src/engine/store.ts",
    "packages/front-core/src/engine/runtime.ts",
    "packages/web-wallet/src/features/paylink/paylinkExit.test.ts",
    "packages/web-wallet/test/support/session.ts",
    "packages/web-wallet/src/vite-env.d.ts",
  ])
    assert.equal(isModuleScope(file), false, file)
})
