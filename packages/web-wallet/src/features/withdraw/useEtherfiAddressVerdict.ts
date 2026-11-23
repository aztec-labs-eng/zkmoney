import type { Address } from "viem"
import { useLookup } from "@obsidion/front-core/react"
import { useSession } from "../../session/session"
import type { EtherfiAddressVerdict } from "@obsidion/front-core"

const DEBOUNCE_MS = 300

/**
 * The verdict for the address in the field: `idle` while there is none, `checking` through the
 * debounce and the read, and a result only for the address still there. With `waitMs`, a read
 * still running by then reads `unknown` until its answer lands. `retry` reads again.
 */
export function useEtherfiAddressVerdict(
  address: Address | null,
  waitMs?: number,
): EtherfiAddressVerdict & { retry(): void } {
  const { etherfiVerdict } = useSession().page
  const lookup = useLookup(address ?? undefined, etherfiVerdict, {
    delayMs: DEBOUNCE_MS,
    lateMs: waitMs,
  })
  const { retry } = lookup
  if (!address) return { kind: "idle", retry }
  if (lookup.status === "answered") return { ...lookup.value, retry }
  return lookup.status === "waiting" && lookup.late
    ? { kind: "unknown", retry }
    : { kind: "checking", retry }
}
