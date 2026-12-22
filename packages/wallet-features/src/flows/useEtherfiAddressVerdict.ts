import type { Address } from "viem"
import type { EtherfiAddressVerdict, QueryEntry, Session } from "@obsidion/front-core/headless"
import { useLookup } from "@obsidion/front-core/react"
import { selectEtherfiAddressVerdict } from "../withdraw/etherfi"

const DEBOUNCE_MS = 300

type VerdictPage = { etherfiVerdict(address: Address): QueryEntry<EtherfiAddressVerdict> }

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
