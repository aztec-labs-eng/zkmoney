import type { IStorageAdapter } from "@obsidion/front-core"

/**
 * What a funnel has already reported, by id, so a reload or a second surface never reports it again.
 * The marks persist in `storage` under `key`, and this page keeps its own copy, so a save that fails
 * or never lands changes nothing here. With an `order`, the later of two marks for an id wins.
 * Updates run one at a time, under a Web Lock where the browser has one.
 */
export class FunnelLatch<M> {
  private memory: Record<string, M> = {}
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly key: string,
    private readonly storage: Pick<IStorageAdapter, "getItem" | "setItem">,
    private readonly order?: readonly M[],
  ) {}

  /**
   * Diffs the reported marks, emits the events owed and then saves the `next` marks, so a lost save
   * can repeat an event on a later page but never lose one. A diff that returns nothing changes
   * nothing. Never rejects: analytics must not break the caller.
   */
  update<E>(
    diff: (
      reported: Readonly<Record<string, M>>,
    ) => { events: E[]; next: Record<string, M> } | undefined,
    emit: (events: E[]) => void,
  ): Promise<void> {
    const run = this.queue
      .then(() =>
        locked(this.key, async () => {
          const result = diff(this.merged(await this.read()))
          if (!result) return
          emit(result.events)
          this.memory = result.next
          void this.storage.setItem(this.key, JSON.stringify(result.next)).catch(() => {})
        }),
      )
      .catch(() => {})
    this.queue = run
    return run
  }

  /** True exactly once per id. */
  async once(id: string, mark: M): Promise<boolean> {
    let first = false
    await this.update(
      (reported) =>
        id in reported ? undefined : { events: [true], next: { ...reported, [id]: mark } },
      () => {
        first = true
      },
    )
    return first
  }

  private merged(stored: Record<string, M>): Record<string, M> {
    const marks = { ...stored }
    const rank = (mark: M | undefined) => (mark === undefined ? -1 : this.order?.indexOf(mark) ?? 0)
    for (const [id, mark] of Object.entries(this.memory)) {
      if (rank(mark) > rank(stored[id])) marks[id] = mark
    }
    return marks
  }

  private async read(): Promise<Record<string, M>> {
    try {
      return (JSON.parse((await this.storage.getItem(this.key)) ?? "{}") as Record<string, M>) ?? {}
    } catch {
      return {}
    }
  }
}

function locked<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const locks = navigator.locks as LockManager | undefined
  return locks ? locks.request(`funnel:${name}`, fn) : fn()
}

/**
 * Events owed for `items` against the milestones already `reported`, in `order`. An item first seen
 * past several milestones reports each of them at once; one that falls back keeps its mark, so a
 * milestone never reports twice. Only items `milestone` names stay marked.
 */
export function milestoneTransitions<T, M extends string, E>(
  items: readonly T[],
  reported: Readonly<Record<string, M>>,
  order: readonly M[],
  milestone: (item: T) => { id: string; reached: M | undefined } | undefined,
  event: (item: T, milestone: M) => E,
): { events: E[]; next: Record<string, M> } {
  const events: E[] = []
  const next: Record<string, M> = {}
  for (const item of items) {
    const at = milestone(item)
    if (!at) continue
    const prior = reported[at.id]
    const from = prior === undefined ? 0 : order.indexOf(prior) + 1
    const to = at.reached === undefined ? -1 : order.indexOf(at.reached)
    for (let i = from; i <= to; i++) events.push(event(item, order[i]))
    const mark = Math.max(from - 1, to)
    if (mark >= 0) next[at.id] = order[mark]
  }
  return { events, next }
}
