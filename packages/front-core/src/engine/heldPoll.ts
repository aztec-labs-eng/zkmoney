import type { Resource, ResourceState } from "./resource"
import { task, within } from "./runtime"
import { derived, holding, memoryStore, type ReadonlyStore } from "./store"

/** A poll's last answer. A failed read keeps the value the last read of the same key gave. */
export type PollAnswer<K, V> = { key: K; value?: V; failed?: true }

/**
 * A task that polls only while a view reads it, every `every` ms while the page shows. `read(q)`
 * is the answer for q's key, one store per key, which takes the rest of q from its first read. Its
 * readers ask for that key, and the task polls only the key asked last: a new key aborts the read
 * in flight and reads at once (`woken`). A key's store goes once no view reads it, and the answer
 * clears once no view reads the poll. `latest` is the last answer of any key; it asks nothing.
 */
export function heldPoll<Q, K, V>(
  name: string,
  spec: {
    key(query: Q): K
    every: number
    read(query: Q, ctx: { signal: AbortSignal; woken: boolean }): Promise<V>
  },
) {
  type Ask = { key: K; query: Q }
  const answers = memoryStore<PollAnswer<K, V> | undefined>(undefined)
  const asked = memoryStore<ResourceState<Ask>>({ status: "pending" })
  const need: Resource<Ask> = { ...asked.readonly, name, demand() {}, retry() {}, close() {} }
  const holds: Ask[] = []
  const reads = new Map<K, ReadonlyStore<PollAnswer<K, V> | undefined>>()
  const ask = () => {
    const latest = holds.at(-1)
    const current = asked.get()
    if (latest && (current.status !== "ready" || !Object.is(current.value.key, latest.key)))
      asked.set({ status: "ready", value: latest })
  }

  const polled = task(name, {
    needs: { asked: need },
    every: spec.every,
    async run({ asked: { key, query }, signal, woken }) {
      try {
        const value = await within(spec.read(query, { signal, woken }), name, { signal })
        if (!signal.aborted) answers.set({ key, value })
      } catch (error) {
        if (signal.aborted) throw error
        const last = answers.get()
        answers.set({
          key,
          value: last && Object.is(last.key, key) ? last.value : undefined,
          failed: true,
        })
        throw error
      }
    },
  })
  return {
    task: polled,
    latest: answers.readonly,
    /** Reads the asked key again now; a read in flight is dropped, so its older answer never lands. */
    refresh() {
      const current = asked.get()
      if (current.status === "ready") asked.set({ status: "ready", value: { ...current.value } })
    },
    read(query: Q) {
      const key = spec.key(query)
      const cached = reads.get(key)
      if (cached) return cached
      const entry: Ask = { key, query }
      const own = derived([answers], (a) => (a && Object.is(a.key, key) ? a : undefined))
      const read: ReadonlyStore<PollAnswer<K, V> | undefined> = holding(own, () => {
        holds.push(entry)
        if (!reads.has(key)) reads.set(key, read)
        ask()
        return () => {
          holds.splice(holds.indexOf(entry), 1)
          if (holds.length > 0) ask()
          // Checked after the current task, so a view that swaps its read for a new key never lets go.
          queueMicrotask(() => {
            if (!holds.includes(entry) && reads.get(key) === read) reads.delete(key)
            if (holds.length > 0) return
            answers.set(undefined)
            asked.set({ status: "pending" })
          })
        }
      })
      reads.set(key, read)
      return read
    },
  }
}
