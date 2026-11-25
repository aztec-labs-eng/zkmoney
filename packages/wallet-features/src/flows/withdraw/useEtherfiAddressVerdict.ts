import type { Address } from "viem"
import type { EtherfiAddressVerdict, QueryEntry, Session } from "@obsidion/front-core/headless"
import { useLookup } from "@obsidion/front-core/react"
import { selectEtherfiAddressVerdict } from "../../withdraw/etherfi"

const DEBOUNCE_MS = 300

/** What the hook reads of the front's page: its ether.fi verdict for an address. */
type VerdictPage = { etherfiVerdict(address: Address): QueryEntry<EtherfiAddressVerdict> }

/**
 * The verdict for the address in the field: `idle` while there is none, `checking` through the
 * debounce and the read, and a result only for the address still there. With `waitMs`, a read
 * still running by then reads `unknown` until its answer lands. `retry` reads again.
 */
export function useEtherfiAddressVerdict(
  { page }: Pick<Session, "page"> & { page: VerdictPage },
  address: Address | null,
  waitMs?: number,
): EtherfiAddressVerdict & { retry(): void } {
  const { etherfiVerdict } = page
  const lookup = useLookup(address ?? undefined, etherfiVerdict, {
    delayMs: DEBOUNCE_MS,
    lateMs: waitMs,
  })
  return { ...selectEtherfiAddressVerdict(address, lookup), retry: lookup.retry }
}
