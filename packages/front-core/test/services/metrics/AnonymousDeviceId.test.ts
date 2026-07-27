import { describe, expect, it } from "vitest"

import {
  AnonymousDeviceIdProvider,
  UUID_V4_REGEX,
} from "../../../src/core/services/metrics/AnonymousDeviceId"
import { FakeSecureIdStore, makeUuidSequence } from "./helpers"

describe("AnonymousDeviceIdProvider", () => {
  it("generates a valid random v4 UUID and stores it in the secure store", async () => {
    const store = new FakeSecureIdStore()
    const provider = new AnonymousDeviceIdProvider(store)

    const id = await provider.getId()

    expect(id).toMatch(UUID_V4_REGEX)
    expect(store.value).toBe(id)
    expect(store.setCalls).toBe(1)
  })

  it("repeated reads return the same identifier", async () => {
    const provider = new AnonymousDeviceIdProvider(new FakeSecureIdStore())
    const first = await provider.getId()
    expect(await provider.getId()).toBe(first)
    expect(await provider.getId()).toBe(first)
  })

  it("a reconstructed provider returns the persisted identifier", async () => {
    const store = new FakeSecureIdStore()
    const first = await new AnonymousDeviceIdProvider(store).getId()

    const second = await new AnonymousDeviceIdProvider(store).getId()

    expect(second).toBe(first)
    expect(store.setCalls).toBe(1)
  })

  it("concurrent reads persist exactly one identifier", async () => {
    const store = new FakeSecureIdStore()
    const provider = new AnonymousDeviceIdProvider(store)

    const [a, b, c] = await Promise.all([provider.getId(), provider.getId(), provider.getId()])

    expect(a).toBe(b)
    expect(b).toBe(c)
    expect(store.setCalls).toBe(1)
  })

  it("discards a persisted value that is not a v4 UUID", async () => {
    const store = new FakeSecureIdStore()
    store.value = "not-a-uuid"

    const id = await new AnonymousDeviceIdProvider(store).getId()

    expect(id).toMatch(UUID_V4_REGEX)
    expect(store.value).toBe(id)
  })

  it("reset persists a different identifier and subsequent reads return it", async () => {
    const store = new FakeSecureIdStore()
    const provider = new AnonymousDeviceIdProvider(store)
    const before = await provider.getId()

    const after = await provider.reset()

    expect(after).toMatch(UUID_V4_REGEX)
    expect(after).not.toBe(before)
    expect(store.value).toBe(after)
    expect(await provider.getId()).toBe(after)
  })

  it("reset retries a degenerate generator until the id differs", async () => {
    const store = new FakeSecureIdStore()
    const seq = makeUuidSequence()
    const first = seq() // …-0001
    let calls = 0
    // Repeats the current id twice before yielding a fresh one.
    const generator = () => {
      calls++
      return calls <= 3 ? first : seq()
    }
    const provider = new AnonymousDeviceIdProvider(store, generator)
    expect(await provider.getId()).toBe(first)

    const next = await provider.reset()

    expect(next).not.toBe(first)
    expect(store.value).toBe(next)
  })

  it("reset throws when the generator can never produce a fresh id", async () => {
    const store = new FakeSecureIdStore()
    const provider = new AnonymousDeviceIdProvider(
      store,
      () => "00000000-0000-4000-8000-000000000001",
    )
    await provider.getId()

    await expect(provider.reset()).rejects.toThrow(/fresh v4 UUID/)
  })

  it("fails closed when the secure store cannot be read", async () => {
    const store = new FakeSecureIdStore()
    store.failReads = true

    await expect(new AnonymousDeviceIdProvider(store).getId()).rejects.toThrow(/read failed/)
  })

  it("fails closed when the secure store cannot be written", async () => {
    const store = new FakeSecureIdStore()
    store.failWrites = true

    await expect(new AnonymousDeviceIdProvider(store).getId()).rejects.toThrow(/write failed/)
    expect(store.value).toBeNull()
  })

  it("recovers after a transient store failure without caching the error", async () => {
    const store = new FakeSecureIdStore()
    store.failReads = true
    const provider = new AnonymousDeviceIdProvider(store)
    await expect(provider.getId()).rejects.toThrow()

    store.failReads = false
    const id = await provider.getId()
    expect(id).toMatch(UUID_V4_REGEX)
  })
})
