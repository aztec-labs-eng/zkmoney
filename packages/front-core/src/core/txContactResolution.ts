import type { ContactRow } from "../engine/contacts/contacts"

function bareTagFromCounterparty(counterparty: string): string {
  let bare = counterparty.trim()
  if (bare.startsWith("@")) bare = bare.slice(1)
  if (bare.endsWith(".zk.money")) bare = bare.slice(0, -".zk.money".length)
  return bare
}

export interface TxContactDirectory {
  contacts: ContactRow[]
  lookup: (idOrTag: string) => ContactRow | undefined
}

export function resolveContactByCounterparty(
  value: string,
  directory: TxContactDirectory,
): ContactRow | undefined {
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return resolveContactForTx(trimmed, trimmed, directory)
}

export function resolveContactForTx(
  counterparty: string,
  counterpartyAddress: string | undefined,
  directory: TxContactDirectory,
): ContactRow | undefined {
  if (counterpartyAddress) {
    const needle = counterpartyAddress.toLowerCase()
    const byAddr = directory.contacts.find((c) => c.address.toLowerCase() === needle)
    if (byAddr) return byAddr
  }
  const bare = bareTagFromCounterparty(counterparty)
  return directory.lookup(bare) ?? directory.lookup(counterparty)
}
