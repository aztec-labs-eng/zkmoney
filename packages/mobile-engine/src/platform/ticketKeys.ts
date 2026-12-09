import {
  memoryStore,
  TICKET_SIGNUP_PREFIX,
  TICKET_SPENT_KEY,
  type Database,
  type ReadonlyStore,
  type TicketDeviceKeys,
} from "@obsidion/front-core/headless"

/** The page's ticket keys: read once by `load`, then kept current by each commit's writes. */
export interface TicketKeys extends ReadonlyStore<TicketDeviceKeys> {
  /**
   * Reads the saved keys at its turn among the database's writes, so it sees every earlier commit
   * and a later one lands over it. The page awaits it once its wallet database opens.
   */
  load(): Promise<void>
}

/**
 * The device keys a paylink's golden ticket reads, in the page's wallet database under front-core's
 * names, as the web keeps them: the account each link's ticket signup bound, and the links whose
 * ticket this phone saw refused as spent. A sign-out deletes them with the page's stores.
 */
export function ticketKeys(db: Database): TicketKeys {
  let signups: ReadonlyMap<string, string> = new Map()
  let spent: string | null = null
  let loaded = false
  const state = memoryStore<TicketDeviceKeys>({
    ticketSignups: signups,
    ticketSpent: spent,
    loaded,
  })
  const publish = () => state.set({ ticketSignups: signups, ticketSpent: spent, loaded })
  db.onCommit((ops) => {
    const next = new Map(signups)
    let changed = false
    for (const [key, value] of ops) {
      if (key === TICKET_SPENT_KEY) spent = value
      else if (!key.startsWith(TICKET_SIGNUP_PREFIX)) continue
      else if (value === null) next.delete(key)
      else next.set(key, value)
      changed = true
    }
    if (!changed) return
    signups = next
    publish()
  })
  return {
    ...state.readonly,
    async load() {
      await db.write(async (w) => {
        signups = new Map(await db.range(TICKET_SIGNUP_PREFIX))
        spent = (await w.get(TICKET_SPENT_KEY)) ?? null
        loaded = true
      })
      publish()
    },
  }
}
