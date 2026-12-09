import {
  type Database,
  memoryBackend,
  memoryStore,
  openDatabase,
  TICKET_SIGNUP_PREFIX,
  type TicketDevice,
  type TicketDeviceKeys,
} from "@obsidion/front-core/headless"

/**
 * A page's database and its device keys, which follow each commit's ticket signups as the web's
 * `deviceState` does. The keys start empty, so the database must too. web-wallet's
 * ticketSignupAccount test holds the two to the same keys.
 */
export function ticketDevice(database: Database = openDatabase(memoryBackend())): TicketDevice {
  const device = memoryStore<TicketDeviceKeys>({
    ticketSignups: new Map(),
    ticketSpent: null,
    loaded: true,
  })
  database.onCommit((ops) => {
    const signups = new Map(device.get().ticketSignups)
    for (const [key, value] of ops)
      if (!key.startsWith(TICKET_SIGNUP_PREFIX)) continue
      else if (value === null) signups.delete(key)
      else signups.set(key, value)
    device.set({ ...device.get(), ticketSignups: signups })
  })
  return { database, device: device.readonly }
}
