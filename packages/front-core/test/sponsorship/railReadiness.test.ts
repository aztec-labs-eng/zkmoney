// @vitest-environment node
/** The sponsored-rail check: asked while subscribed and pending, waiting out a message import. */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createPace } from "@obsidion/core/cadence"
import type { ContractService, ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import type { ClaimSponsorContext } from "@obsidion/sdk"
import {
  RAIL_REGISTERED,
  railWaits,
  sponsoredRail,
  sponsoredRailPending,
  type AccountRailDeps,
  type RailServices,
} from "../../src/core/sponsorship"
import { memoryStore } from "../../src/engine/store"
import { queries } from "../../src/engine/query"
import { fixed } from "../../src/engine/service"
import {
  RegistrationPendingError,
  type RegistrationPending,
} from "../../src/oxide/registrationGate"

const MESSAGE: RegistrationPending = { pending: "message" }
const IMPORT: RegistrationPending = { pending: "import", messageHash: Fr.ONE }

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** A rail whose reads answer `answers` in turn, then the last one again. */
function rail(
  answers: (RegistrationPending | false)[],
  read?: (ready: RailServices) => Promise<RegistrationPending | false>,
) {
  const pace = createPace({ signalled: true })
  const query = queries({ pace, visible: memoryStore(true).readonly, now: () => Date.now() })
  let imported = () => {}
  let reads = 0
  const entry = sponsoredRail(
    query,
    {
      wallet: fixed("wallet", { node: {} } as ObsidionWallet),
      contractService: fixed("contractService", {} as ContractService),
      account: fixed("account", {} as ObsidionAccount),
    },
    {
      read:
        read ?? (async () => answers[Math.min(reads++, answers.length - 1)] as RegistrationPending),
      imported: () => new Promise<boolean>((resolve) => (imported = () => resolve(true))),
    },
  )
  return {
    reads: () => reads,
    pace,
    imported: () => imported(),
    entry,
    value: () => {
      const s = entry.get()
      return s.status === "ready" ? s.value : undefined
    },
  }
}

describe("sponsoredRail", () => {
  it("asks again on each poll while subscribed, and stops when the last subscriber leaves", async () => {
    const r = rail([MESSAGE])
    const off = r.entry.subscribe(() => {})
    await settle()
    r.pace.wake()
    await settle()
    expect([r.reads(), r.value()]).toEqual([2, MESSAGE])

    off()
    r.pace.wake()
    await settle()
    expect(r.reads()).toBe(2)
  })

  it("stops asking once the account can ride the rail", async () => {
    const r = rail([MESSAGE, false])
    const off = r.entry.subscribe(() => {})
    await settle()
    r.pace.wake()
    await settle()
    r.pace.wake()
    await settle()
    expect([r.reads(), r.value()]).toEqual([2, false])
    off()
  })

  it("keeps a read that cannot answer as read-error", async () => {
    const r = rail([], () => sponsoredRailPending({} as AccountRailDeps))
    expect(await r.entry.read()).toEqual({ pending: "read-error" })
  })

  it("asks again once the message imports", async () => {
    const r = rail([IMPORT, MESSAGE])
    const read = r.entry.read()
    await settle()
    expect(r.reads()).toBe(1)
    r.imported()
    expect(await read).toEqual(MESSAGE)
    expect(r.reads()).toBe(2)
  })
})

describe("sponsoredRailPending", () => {
  const RAIL = {} as AccountRailDeps

  it("reads the account as ready once the registered rail sponsors it", async () => {
    const asked: string[] = []
    const sponsor = async (_: AccountRailDeps, railName: string) => {
      asked.push(railName)
      return {} as ClaimSponsorContext
    }
    expect(await sponsoredRailPending(RAIL, sponsor)).toBe(false)
    expect(asked).toEqual([RAIL_REGISTERED])
  })

  it("answers why the rail cannot sponsor the account yet", async () => {
    const sponsor = () => Promise.reject(new RegistrationPendingError(MESSAGE))
    expect(await sponsoredRailPending(RAIL, sponsor)).toEqual(MESSAGE)
  })

  it("answers read-error for any other failure", async () => {
    const sponsor = () => Promise.reject(new Error("node unreachable"))
    expect(await sponsoredRailPending(RAIL, sponsor)).toEqual({ pending: "read-error" })
  })
})

describe("railWaits", () => {
  it.each([
    { name: "unread", state: { status: "pending" } as const, waits: undefined },
    { name: "pending", state: { status: "ready", value: MESSAGE } as const, waits: true },
    { name: "ready to ride", state: { status: "ready", value: false } as const, waits: false },
  ])("reads $name as $waits", ({ state, waits }) => {
    expect(railWaits(state as Parameters<typeof railWaits>[0])).toBe(waits)
  })
})
