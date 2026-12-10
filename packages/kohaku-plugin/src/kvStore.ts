/**
 * An `AztecAsyncKVStore` over Kohaku's host `Storage`, which has only async string `get` and `set`:
 * no delete, no range scan, no transaction. The whole store lives in memory, ordered like kv-store's
 * own backends (keys by `ordered-binary`, values by `msgpackr`). It persists as a snapshot plus a
 * journal of committed writes; a store whose journal outgrows its snapshot writes a new snapshot.
 *
 * Storage keys under `namespace`: `head` names the live snapshot and journal, `snap/<gen>/<i>` holds
 * the snapshot's chunks and `log/<seq>` one commit each. A commit writes its journal entry before the
 * head, so a crash between the two loses that commit and nothing else.
 *
 * A container named in `memoryOnly` lives only in memory: its writes reach neither the journal nor a
 * snapshot, so the store opens without it.
 */
import type {
  AztecAsyncArray,
  AztecAsyncCounter,
  AztecAsyncKVStore,
  AztecAsyncMap,
  AztecAsyncMultiMap,
  AztecAsyncSet,
  AztecAsyncSingleton,
  Key,
  Range,
  StoreSize,
} from "@aztec-labs/kv-store"
import type { Storage } from "@kohaku-eth/plugins"
import { Buffer } from "buffer"
import { Encoder } from "msgpackr"
import { fromBufferKey, toBufferKey } from "ordered-binary"

const CHUNK_CHARS = 512 * 1024
const MIN_COMPACT_CHARS = 1024 * 1024

type Op =
  | ["set", string, string, string]
  | ["many", string, string, string[]]
  | ["del", string, string]
  | ["clearAll"]

interface Head {
  gen: number
  chunks: number
  /** First journal entry after the snapshot. */
  from: number
  /** Next journal entry. */
  next: number
  snapshotChars: number
  logChars: number
}

type Slot = Uint8Array | Uint8Array[]

interface Container {
  keys: string[]
  values: Map<string, Slot>
}

const EMPTY_HEAD: Head = { gen: 0, chunks: 0, from: 0, next: 0, snapshotChars: 0, logChars: 0 }

const encoder = new Encoder()
const pack = (value: unknown): Uint8Array => encoder.pack(value)
function unpack<V>(bytes: Uint8Array): V {
  const value = encoder.unpack(bytes)
  return (value instanceof Uint8Array && !Buffer.isBuffer(value) ? Buffer.from(value) : value) as V
}

const keyHex = (key: Key): string =>
  Buffer.from(toBufferKey(Array.isArray(key) ? key : [key])).toString("hex")
function hexKey<K>(hex: string): K {
  const parsed = fromBufferKey(Buffer.from(hex, "hex"))
  return (Array.isArray(parsed) && parsed.length === 1 ? parsed[0] : parsed) as K
}
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64")
const fromB64 = (text: string): Uint8Array => Buffer.from(text, "base64")

/** First index whose key is at or past `hex` (`after`: past it). */
function bound(keys: readonly string[], hex: string, after: boolean): number {
  let lo = 0
  let hi = keys.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    const k = keys[mid]!
    if (k < hex || (after && k === hex)) lo = mid + 1
    else hi = mid
  }
  return lo
}

export class KohakuKvStore implements AztecAsyncKVStore {
  private readonly containers = new Map<string, Container>()
  private pending: Op[] = []
  private txOps: Op[] | undefined
  private undo: (() => void)[] = []
  private txQueue: Promise<unknown> = Promise.resolve()
  private writing: Promise<void> = Promise.resolve()
  private flushTimer: ReturnType<typeof setTimeout> | undefined

  private constructor(
    private readonly storage: Storage,
    private readonly namespace: string,
    private head: Head,
    private readonly memoryOnly: ReadonlySet<string>,
  ) {}

  /**
   * Opens the store `namespace` holds in `storage`, replaying its snapshot and journal. `memoryOnly`
   * names containers by their kind and name, such as `map:contract_artifacts`.
   */
  static async open(
    storage: Storage,
    namespace: string,
    { memoryOnly = [] }: { memoryOnly?: readonly string[] } = {},
  ): Promise<KohakuKvStore> {
    const raw = await storage.get(`${namespace}/head`)
    const store = new KohakuKvStore(
      storage,
      namespace,
      raw ? (JSON.parse(raw) as Head) : EMPTY_HEAD,
      new Set(memoryOnly),
    )
    await store.load()
    return store
  }

  private async load(): Promise<void> {
    const { gen, chunks, from, next } = this.head
    if (chunks > 0) {
      const parts = await Promise.all(
        Array.from({ length: chunks }, (_, i) => this.read(`snap/${gen}/${i}`)),
      )
      const snapshot = JSON.parse(parts.join("")) as Record<string, [string, string | string[]][]>
      for (const [name, entries] of Object.entries(snapshot)) {
        const container = this.container(name)
        for (const [hex, value] of entries) {
          container.keys.push(hex)
          container.values.set(hex, typeof value === "string" ? fromB64(value) : value.map(fromB64))
        }
      }
    }
    for (let seq = from; seq < next; seq++) {
      for (const op of JSON.parse(await this.read(`log/${seq}`)) as Op[]) this.apply(op)
    }
  }

  private async read(key: string): Promise<string> {
    const value = await this.storage.get(`${this.namespace}/${key}`)
    if (value === null) throw new Error(`kohaku store ${this.namespace} lost ${key}`)
    return value
  }

  container(name: string): Container {
    let container = this.containers.get(name)
    if (!container) {
      container = { keys: [], values: new Map() }
      this.containers.set(name, container)
    }
    return container
  }

  private apply(op: Op): void {
    switch (op[0]) {
      case "set":
        return this.put(this.container(op[1]), op[2], fromB64(op[3]))
      case "many":
        return this.put(this.container(op[1]), op[2], op[3].map(fromB64))
      case "del":
        return this.remove(this.container(op[1]), op[2])
      case "clearAll":
        return this.containers.clear()
    }
  }

  private put(container: Container, hex: string, slot: Slot): void {
    if (!container.values.has(hex)) container.keys.splice(bound(container.keys, hex, false), 0, hex)
    container.values.set(hex, slot)
  }

  private remove(container: Container, hex: string): void {
    if (!container.values.delete(hex)) return
    container.keys.splice(bound(container.keys, hex, false), 1)
  }

  /** Writes `slot` under `hex` in container `name`, or deletes the key when `slot` is undefined. */
  write(name: string, hex: string, slot: Slot | undefined): void {
    const container = this.container(name)
    const before = container.values.get(hex)
    if (slot === undefined) this.remove(container, hex)
    else this.put(container, hex, slot)
    const undo = () => {
      if (before === undefined) this.remove(container, hex)
      else this.put(container, hex, before)
    }
    if (this.memoryOnly.has(name)) {
      if (this.txOps) this.undo.push(undo)
      return
    }
    this.record(
      slot === undefined
        ? ["del", name, hex]
        : slot instanceof Uint8Array
        ? ["set", name, hex, b64(slot)]
        : ["many", name, hex, slot.map(b64)],
      undo,
    )
  }

  private record(op: Op, undo: () => void): void {
    if (this.txOps) {
      this.txOps.push(op)
      this.undo.push(undo)
      return
    }
    this.pending.push(op)
    this.flushTimer ??= setTimeout(() => {
      this.flushTimer = undefined
      void this.flush()
    }, 0)
  }

  openMap<K extends Key, V>(name: string): AztecAsyncMap<K, V> {
    return new KohakuMap<K, V>(this, `map:${name}`)
  }

  openMultiMap<K extends Key, V>(name: string): AztecAsyncMultiMap<K, V> {
    return new KohakuMultiMap<K, V>(this, `multimap:${name}`)
  }

  openSet<K extends Key>(name: string): AztecAsyncSet<K> {
    const map = new KohakuMap<K, true>(this, `set:${name}`)
    return {
      add: (key) => map.set(key, true),
      delete: (key) => map.delete(key),
      hasAsync: (key) => map.hasAsync(key),
      entriesAsync: (range) => map.keysAsync(range),
    }
  }

  openSingleton<T>(name: string): AztecAsyncSingleton<T> {
    const map = new KohakuMap<string, T>(this, `singleton:${name}`)
    return {
      getAsync: () => map.getAsync(""),
      set: async (value) => {
        await map.set("", value)
        return true
      },
      delete: async () => {
        await map.delete("")
        return true
      },
    }
  }

  openArray<T>(name: string): AztecAsyncArray<T> {
    return new KohakuArray<T>(this, `array:${name}`)
  }

  openCounter<K extends Key>(name: string): AztecAsyncCounter<K> {
    const map = new KohakuMap<K, number>(this, `counter:${name}`)
    const put = (key: K, value: number) => (value === 0 ? map.delete(key) : map.set(key, value))
    return {
      getAsync: async (key) => (await map.getAsync(key)) ?? 0,
      set: put,
      update: async (key, delta) => put(key, ((await map.getAsync(key)) ?? 0) + delta),
      keysAsync: (range) => map.keysAsync(range),
      entriesAsync: (range) => map.entriesAsync(range),
    }
  }

  /**
   * Runs `callback` alone among transactions; its writes commit as one journal entry, or roll back
   * when it throws. A transaction opened inside another joins it.
   */
  transactionAsync<T>(callback: () => Promise<T>): Promise<T> {
    if (this.txOps) return callback()
    const run = async () => {
      this.txOps = []
      this.undo = []
      try {
        const result = await callback()
        const ops = this.txOps
        this.txOps = undefined
        this.persist([...this.takePending(), ...ops])
        await this.writing
        return result
      } catch (e) {
        for (const undo of this.undo.reverse()) undo()
        this.txOps = undefined
        throw e
      }
    }
    const result = this.txQueue.then(run, run)
    this.txQueue = result.catch(() => undefined)
    return result
  }

  private takePending(): Op[] {
    const ops = this.pending
    this.pending = []
    return ops
  }

  /** Persists every write made so far. */
  async flush(): Promise<void> {
    this.persist(this.takePending())
    await this.writing
  }

  private persist(ops: Op[]): void {
    if (ops.length === 0) return
    const entry = JSON.stringify(ops)
    this.writing = this.writing.then(async () => {
      const head = this.head
      const next: Head = { ...head, next: head.next + 1, logChars: head.logChars + entry.length }
      await this.storage.set(`${this.namespace}/log/${head.next}`, entry)
      await this.storage.set(`${this.namespace}/head`, JSON.stringify(next))
      this.head = next
      if (next.logChars > Math.max(MIN_COMPACT_CHARS, next.snapshotChars)) await this.compact()
    })
  }

  /** Writes the store as a new snapshot, then blanks the old snapshot and journal. */
  private async compact(): Promise<void> {
    const snapshot: Record<string, [string, string | string[]][]> = {}
    for (const [name, { keys, values }] of this.containers) {
      if (this.memoryOnly.has(name)) continue
      snapshot[name] = keys.map((hex) => {
        const slot = values.get(hex)!
        return [hex, slot instanceof Uint8Array ? b64(slot) : slot.map(b64)]
      })
    }
    const text = JSON.stringify(snapshot)
    const old = this.head
    const gen = old.gen + 1
    const chunks = Math.ceil(text.length / CHUNK_CHARS)
    for (let i = 0; i < chunks; i++) {
      await this.storage.set(
        `${this.namespace}/snap/${gen}/${i}`,
        text.slice(i * CHUNK_CHARS, (i + 1) * CHUNK_CHARS),
      )
    }
    const head: Head = {
      gen,
      chunks,
      from: old.next,
      next: old.next,
      snapshotChars: text.length,
      logChars: 0,
    }
    await this.storage.set(`${this.namespace}/head`, JSON.stringify(head))
    this.head = head
    for (let i = 0; i < old.chunks; i++) {
      await this.storage.set(`${this.namespace}/snap/${old.gen}/${i}`, "")
    }
    for (let seq = old.from; seq < old.next; seq++) {
      await this.storage.set(`${this.namespace}/log/${seq}`, "")
    }
  }

  async clear(): Promise<void> {
    const before = new Map(this.containers)
    this.containers.clear()
    this.record(["clearAll"], () => {
      for (const [name, container] of before) this.containers.set(name, container)
    })
    if (!this.txOps) await this.flush()
  }

  delete(): Promise<void> {
    return this.clear()
  }

  async estimateSize(): Promise<StoreSize> {
    let numItems = 0
    for (const { keys } of this.containers.values()) numItems += keys.length
    const physicalFileSize = this.head.snapshotChars + this.head.logChars
    return { mappingSize: 0, physicalFileSize, actualSize: physicalFileSize, numItems }
  }

  async close(): Promise<void> {
    clearTimeout(this.flushTimer)
    this.flushTimer = undefined
    await this.flush()
  }

  backupTo(): Promise<void> {
    return Promise.reject(new Error("a Kohaku-backed store has no files to back up"))
  }
}

class KohakuMap<K extends Key, V> implements AztecAsyncMap<K, V> {
  constructor(protected readonly store: KohakuKvStore, protected readonly name: string) {}

  protected slot(key: K): Slot | undefined {
    return this.store.container(this.name).values.get(keyHex(key))
  }

  async getAsync(key: K): Promise<V | undefined> {
    const slot = this.slot(key)
    if (slot === undefined) return undefined
    return unpack<V>(slot instanceof Uint8Array ? slot : slot[0]!)
  }

  async getManyAsync(keys: K[]): Promise<(V | undefined)[]> {
    return Promise.all(keys.map((key) => this.getAsync(key)))
  }

  async hasAsync(key: K): Promise<boolean> {
    return this.slot(key) !== undefined
  }

  async sizeAsync(): Promise<number> {
    return this.store.container(this.name).keys.length
  }

  async set(key: K, value: V): Promise<void> {
    this.store.write(this.name, keyHex(key), pack(value))
  }

  async setMany(entries: { key: K; value: V }[]): Promise<void> {
    await this.store.transactionAsync(async () => {
      for (const { key, value } of entries) await this.set(key, value)
    })
  }

  async setIfNotExists(key: K, value: V): Promise<boolean> {
    if (await this.hasAsync(key)) return false
    await this.set(key, value)
    return true
  }

  async delete(key: K): Promise<void> {
    this.store.write(this.name, keyHex(key), undefined)
  }

  /** The keys `range` selects, read when iteration starts: `[start, end)` forward, `(start, end]` in reverse. */
  protected select(range: Range<K> = {}): string[] {
    const { keys } = this.store.container(this.name)
    const reverse = !!range.reverse
    const lo = range.start === undefined ? 0 : bound(keys, keyHex(range.start), reverse)
    const hi = range.end === undefined ? keys.length : bound(keys, keyHex(range.end), reverse)
    const picked = keys.slice(lo, Math.max(lo, hi))
    if (reverse) picked.reverse()
    return range.limit === undefined ? picked : picked.slice(0, range.limit)
  }

  async *entriesAsync(range?: Range<K>): AsyncIterableIterator<[K, V]> {
    const { values } = this.store.container(this.name)
    for (const hex of this.select(range)) {
      const slot = values.get(hex)
      if (slot === undefined) continue
      for (const bytes of slot instanceof Uint8Array ? [slot] : slot) {
        yield [hexKey<K>(hex), unpack<V>(bytes)]
      }
    }
  }

  async *valuesAsync(range?: Range<K>): AsyncIterableIterator<V> {
    for await (const [, value] of this.entriesAsync(range)) yield value
  }

  async *keysAsync(range?: Range<K>): AsyncIterableIterator<K> {
    const { values } = this.store.container(this.name)
    for (const hex of this.select(range)) if (values.has(hex)) yield hexKey<K>(hex)
  }
}

class KohakuMultiMap<K extends Key, V> extends KohakuMap<K, V> implements AztecAsyncMultiMap<K, V> {
  private list(key: K): Uint8Array[] {
    const slot = this.slot(key)
    return slot === undefined ? [] : slot instanceof Uint8Array ? [slot] : slot
  }

  override async set(key: K, value: V): Promise<void> {
    const bytes = pack(value)
    const list = this.list(key)
    if (list.some((held) => Buffer.from(held).equals(bytes))) return
    this.store.write(this.name, keyHex(key), [...list, bytes])
  }

  async *getValuesAsync(key: K): AsyncIterableIterator<V> {
    for (const bytes of this.list(key)) yield unpack<V>(bytes)
  }

  async getValueCountAsync(key: K): Promise<number> {
    return this.list(key).length
  }

  async deleteValue(key: K, value: V): Promise<void> {
    const bytes = Buffer.from(pack(value))
    const list = this.list(key).filter((held) => !bytes.equals(held))
    this.store.write(this.name, keyHex(key), list.length ? list : undefined)
  }
}

class KohakuArray<T> implements AztecAsyncArray<T> {
  private readonly map: KohakuMap<number, T>

  constructor(private readonly store: KohakuKvStore, private readonly name: string) {
    this.map = new KohakuMap<number, T>(store, name)
  }

  private length(): number {
    return this.store.container(this.name).keys.length
  }

  async lengthAsync(): Promise<number> {
    return this.length()
  }

  async push(...values: T[]): Promise<number> {
    await this.store.transactionAsync(async () => {
      for (const value of values) await this.map.set(this.length(), value)
    })
    return this.length()
  }

  async pop(): Promise<T | undefined> {
    const last = this.length() - 1
    if (last < 0) return undefined
    const value = await this.map.getAsync(last)
    await this.map.delete(last)
    return value
  }

  async setAt(index: number, value: T): Promise<boolean> {
    const at = index < 0 ? this.length() + index : index
    if (at < 0 || at >= this.length()) return false
    await this.map.set(at, value)
    return true
  }

  atAsync(index: number): Promise<T | undefined> {
    return this.map.getAsync(index < 0 ? this.length() + index : index)
  }

  entriesAsync(): AsyncIterableIterator<[number, T]> {
    return this.map.entriesAsync()
  }

  valuesAsync(): AsyncIterableIterator<T> {
    return this.map.valuesAsync()
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<T> {
    return this.valuesAsync()
  }
}
