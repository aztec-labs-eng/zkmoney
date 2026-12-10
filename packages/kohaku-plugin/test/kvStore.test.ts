import { MemoryStorage } from "@kohaku-eth/plugins"
import { Buffer } from "buffer"
import { describe, expect, it } from "vitest"
import { KohakuKvStore } from "../src/kvStore"
import { MeteredStorage } from "./support"

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = []
  for await (const item of it) out.push(item)
  return out
}

describe("KohakuKvStore", () => {
  it("orders keys like kv-store and honors range bounds in both directions", async () => {
    const store = await KohakuKvStore.open(new MemoryStorage(), "t")
    const map = store.openMap<number, string>("n")
    for (const n of [10, 2, 33, 1]) await map.set(n, `v${n}`)

    expect(await collect(map.keysAsync())).toEqual([1, 2, 10, 33])
    expect(await collect(map.keysAsync({ start: 2, end: 33 }))).toEqual([2, 10])
    expect(await collect(map.keysAsync({ start: 2, end: 33, reverse: true }))).toEqual([33, 10])
    expect(await collect(map.keysAsync({ reverse: true, limit: 2 }))).toEqual([33, 10])

    const tuples = store.openMap<[string, number], number>("tuples")
    await tuples.set(["b", 1], 1)
    await tuples.set(["a", 2], 2)
    await tuples.set(["a", 10], 3)
    expect(await collect(tuples.keysAsync({ start: ["a"], end: ["b"] }))).toEqual([
      ["a", 2],
      ["a", 10],
    ])
  })

  it("keeps a multimap's values in insertion order without duplicates", async () => {
    const store = await KohakuKvStore.open(new MemoryStorage(), "t")
    const mm = store.openMultiMap<string, string>("mm")
    await mm.set("k", "z")
    await mm.set("k", "a")
    await mm.set("k", "z")
    expect(await collect(mm.getValuesAsync("k"))).toEqual(["z", "a"])
    await mm.deleteValue("k", "z")
    expect(await mm.getValueCountAsync("k")).toBe(1)
    await mm.deleteValue("k", "a")
    expect(await mm.hasAsync("k")).toBe(false)
  })

  it("serves arrays, singletons, sets and counters", async () => {
    const store = await KohakuKvStore.open(new MemoryStorage(), "t")
    const arr = store.openArray<string>("arr")
    expect(await arr.push("a", "b", "c")).toBe(3)
    expect(await arr.atAsync(-1)).toBe("c")
    expect(await arr.setAt(5, "x")).toBe(false)
    expect(await arr.pop()).toBe("c")
    expect(await collect(arr.entriesAsync())).toEqual([
      [0, "a"],
      [1, "b"],
    ])

    const one = store.openSingleton<Buffer>("one")
    await one.set(Buffer.from("hint"))
    const read = await one.getAsync()
    expect(Buffer.isBuffer(read)).toBe(true)
    expect(read!.toString()).toBe("hint")

    const set = store.openSet<string>("set")
    await set.add("x")
    expect(await set.hasAsync("x")).toBe(true)

    const counter = store.openCounter<string>("c")
    await counter.update("k", 2)
    await counter.update("k", -2)
    expect(await counter.getAsync("k")).toBe(0)
    expect(await collect(counter.keysAsync({}))).toEqual([])
  })

  it("rolls a failed transaction back and joins a nested one", async () => {
    const store = await KohakuKvStore.open(new MemoryStorage(), "t")
    const map = store.openMap<string, number>("m")
    await map.set("kept", 1)
    await expect(
      store.transactionAsync(async () => {
        await map.set("kept", 2)
        await map.setMany([{ key: "new", value: 3 }])
        throw new Error("boom")
      }),
    ).rejects.toThrow("boom")
    expect(await map.getAsync("kept")).toBe(1)
    expect(await map.hasAsync("new")).toBe(false)
  })

  it("survives a reopen, through the journal and through a compacted snapshot", async () => {
    const storage = new MemoryStorage()
    const store = await KohakuKvStore.open(storage, "pxe")
    const notes = store.openMap<string, Buffer>("notes")
    const capsules = store.openMultiMap<string, Buffer>("capsules")
    await capsules.set("deposit", Buffer.from("hint-1"))
    await capsules.set("deposit", Buffer.from("hint-2"))
    await store.flush()

    const reopened = await KohakuKvStore.open(storage, "pxe")
    expect(
      (
        await collect(reopened.openMultiMap<string, Buffer>("capsules").getValuesAsync("deposit"))
      ).map(String),
    ).toEqual(["hint-1", "hint-2"])

    const big = Buffer.alloc(1024, 7)
    await store.transactionAsync(async () => {
      for (let i = 0; i < 1500; i++) await notes.set(`note-${i}`, big)
    })
    await notes.delete("note-3")
    await store.close()
    expect((await store.estimateSize()).physicalFileSize).toBeGreaterThan(0)

    const compacted = await KohakuKvStore.open(storage, "pxe")
    const reread = compacted.openMap<string, Buffer>("notes")
    expect(await reread.sizeAsync()).toBe(1499)
    expect((await reread.getAsync("note-1499"))!.equals(big)).toBe(true)
    expect(
      await compacted.openMultiMap<string, Buffer>("capsules").getValueCountAsync("deposit"),
    ).toBe(2)
  })

  it("keeps a memory-only container out of the journal and the snapshot", async () => {
    const storage = new MeteredStorage()
    const options = { memoryOnly: ["map:contract_artifacts"] }
    const store = await KohakuKvStore.open(storage, "pxe", options)
    const artifacts = store.openMap<string, Buffer>("contract_artifacts")
    const notes = store.openMap<string, Buffer>("notes")
    const big = Buffer.alloc(64 * 1024, 7)
    await store.transactionAsync(async () => {
      for (let i = 0; i < 40; i++) await artifacts.set(`class-${i}`, big)
      await notes.set("note", Buffer.from("kept"))
    })
    await expect(
      store.transactionAsync(async () => {
        await artifacts.set("class-0", Buffer.from("rolled back"))
        throw new Error("abort")
      }),
    ).rejects.toThrow("abort")
    expect((await artifacts.getAsync("class-0"))!.equals(big)).toBe(true)
    await store.close()

    expect(storage.held()).toBeLessThan(10_000)

    const reopened = await KohakuKvStore.open(storage, "pxe", options)
    expect(await reopened.openMap<string, Buffer>("contract_artifacts").sizeAsync()).toBe(0)
    expect(String(await reopened.openMap<string, Buffer>("notes").getAsync("note"))).toBe("kept")
  })
})
