import { isDemoMode } from "../../../src/dev/demoFlag"
import * as actual from "../../../src/features/requests/roulette/rouletteTable"
import { encodeSeat, readTable, type Seat } from "../../../src/features/requests/roulette/roulette"
import { pause } from "./control"

export * from "../../../src/features/requests/roulette/rouletteTable"

const tx = (n: number) => `0x${n.toString(16).padStart(64, "0")}`

/** Seats whose spin picks `loser`: the lock hashes are tried until the digest lands on them. */
function rigged(requestId: string, tags: string[], loser: string): Seat[] {
  for (let n = 1; ; n++) {
    const seats = tags.map((tag, i) => ({ tag, lockTx: tx(n * 16 + i) }))
    const table = readTable(requestId, seats.map(encodeSeat), tags.length)
    if (table.phase === "spun" && table.seats[table.loser]!.tag === loser) return seats
  }
}

const open = (tags: string[]) => tags.map((tag, i) => ({ tag, lockTx: tx(i + 1) }))

/** The request id's last digit picks the table. Tables seat four; the demo account is @demo. */
const TABLES: Record<string, (requestId: string) => Seat[]> = {
  "1": () => open(["maya", "sam"]),
  "2": () => open(["maya", "sam", "demo"]),
  "3": (id) => rigged(id, ["maya", "sam", "demo", "leo"], "demo"),
  "4": (id) => rigged(id, ["maya", "sam", "demo", "leo"], "sam"),
  "5": (id) => rigged(id, ["maya", "sam", "leo", "kai"], "leo"),
}

const joined = new Map<string, Seat>()

export const findSeatRecords: typeof actual.findSeatRecords = async (node, classes, requestId) => {
  const table = isDemoMode() ? TABLES[requestId.slice(-1)] : undefined
  if (!table) return actual.findSeatRecords(node, classes, requestId)
  const seat = joined.get(requestId)
  return [...table(requestId), ...(seat ? [seat] : [])].map(encodeSeat)
}

export const sendLock: typeof actual.sendLock = async (session, args, onStage) => {
  if (!isDemoMode()) return actual.sendLock(session, args, onStage)
  await pause(1500)
  return tx(0xd3)
}

export const publishSeat: typeof actual.publishSeat = async (session, requestId, seat) => {
  if (!isDemoMode()) return actual.publishSeat(session, requestId, seat)
  await pause(1500)
  joined.set(requestId, seat)
}
