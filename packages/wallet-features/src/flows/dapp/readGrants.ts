/**
 * The private reads a connected dapp may repeat without asking, for one connection.
 *
 * A read normally takes an approval and a passkey signature each time. The user can instead grant a
 * read's scope once: a contract's named functions for utility calls or simulations, or a contract's
 * private events. A grant lives in memory and ends with the connection. It never covers a function
 * the wallet cannot name, and never every contract.
 */
import type { Capability } from "@aztec-labs/aztec.js/wallet"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core/headless"
import type { DescribedCall } from "@obsidion/sdk"

/** A private read a dapp asks for, as the approval card shows it. */
export type ReadRequest =
  | { kind: "simulate"; calls: DescribedCall[] }
  | { kind: "utility"; calls: DescribedCall[] }
  | { kind: "events"; contract: string; event: string; range: string }

/** `fn` is a function name, or `*` for every function the wallet can name on that contract. */
export type ReadScope =
  | { kind: "utility" | "simulate"; contract: string; fn: string }
  | { kind: "events"; contract: string }

export const ANY_FUNCTION = "*"

const key = (s: ReadScope) =>
  s.kind === "events" ? `events ${s.contract}` : `${s.kind} ${s.contract} ${s.fn}`

const address = (a: unknown) => String(a).toLowerCase()

/** The scopes an approved request grants when the user lets the dapp repeat it. */
export function scopesOf(request: ReadRequest): ReadScope[] {
  if (request.kind === "events") return [{ kind: "events", contract: address(request.contract) }]
  // A call the wallet cannot name is never granted: the user could not tell what it reads.
  if (request.calls.some((c) => !c.functionName)) return []
  return dedupe(
    request.calls.map((c) => ({
      kind: request.kind,
      contract: address(c.contract),
      fn: c.functionName!,
    })),
  )
}

/**
 * The read scopes a capability manifest names explicitly. A `*` contract is left out: the user
 * cannot judge a grant over every contract, so those reads keep asking each time.
 */
export function scopesOfCapabilities(capabilities: readonly Capability[]): ReadScope[] {
  const scopes: ReadScope[] = []
  for (const cap of capabilities) {
    if (cap.type === "simulation") {
      for (const [kind, sub] of [
        ["simulate", cap.transactions],
        ["utility", cap.utilities],
      ] as const) {
        if (!sub || sub.scope === "*") continue
        for (const p of sub.scope)
          if (p.contract !== "*")
            scopes.push({ kind, contract: address(p.contract), fn: p.function })
      }
    } else if (cap.type === "data" && cap.privateEvents && cap.privateEvents.contracts !== "*") {
      for (const c of cap.privateEvents.contracts)
        scopes.push({ kind: "events", contract: address(c) })
    }
  }
  return dedupe(scopes)
}

function dedupe(scopes: ReadScope[]): ReadScope[] {
  const seen = new Map<string, ReadScope>()
  for (const s of scopes) if (!seen.has(key(s))) seen.set(key(s), s)
  return [...seen.values()]
}

function coversCall(scopes: readonly ReadScope[], kind: "utility" | "simulate", c: DescribedCall) {
  if (!c.functionName) return false
  const contract = address(c.contract)
  return scopes.some(
    (s) =>
      s.kind === kind &&
      s.contract === contract &&
      (s.fn === ANY_FUNCTION || s.fn === c.functionName),
  )
}

/**
 * One session's grants: each session holds its own, and they end with it. The screen lists them and
 * can revoke them all. A revoke also voids every grant whose approval began before it, so a passkey
 * prompt that was open during the revoke grants nothing.
 */
export class ReadGrants {
  private readonly store = memoryStore<readonly ReadScope[]>([])
  readonly view: ReadonlyStore<readonly ReadScope[]> = this.store.readonly
  /** Counts revokes: an approval notes it when it begins, and grants only if it is unchanged. */
  private revokes = 0

  /** Where an approval begins: pass it to `add` once the approval completes. */
  mark(): number {
    return this.revokes
  }

  list(): readonly ReadScope[] {
    return this.store.get()
  }

  /** The scopes not granted yet. */
  missing(scopes: readonly ReadScope[]): ReadScope[] {
    const held = new Set(this.list().map(key))
    return scopes.filter((s) => !held.has(key(s)))
  }

  /** Grants `scopes`, unless a revoke came after `since`. Says whether they hold. */
  add(scopes: readonly ReadScope[], since: number): boolean {
    if (since !== this.revokes) return false
    if (this.missing(scopes).length > 0) this.store.set(dedupe([...this.list(), ...scopes]))
    return true
  }

  clear() {
    this.revokes++
    if (this.list().length > 0) this.store.set([])
  }

  /** Whether a grant covers the whole request: every call of it, or its contract's events. */
  covers(request: ReadRequest): boolean {
    const scopes = this.list()
    if (request.kind === "events")
      return scopes.some((s) => s.kind === "events" && s.contract === address(request.contract))
    return (
      request.calls.length > 0 && request.calls.every((c) => coversCall(scopes, request.kind, c))
    )
  }
}
