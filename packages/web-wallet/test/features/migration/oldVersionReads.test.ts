// @vitest-environment node
// The old versions' reads over a fake migration: what each load returns from what the migration reads.
import type { OxideEnvTuple } from "@obsidion/core/types"
import { fixed, type QueryFactory } from "@obsidion/front-core"
import { afterEach, describe, expect, it } from "vitest"
import {
  oldVersionReads,
  type OldVersionAsk,
  type OldVersionMigration,
} from "../../../src/features/migration/oldVersionReads"
import { closeSession } from "../../../src/session/session"
import { openTestSession } from "../../support/session"

afterEach(() => closeSession())

const source = { portal: "0x" + "0a".repeat(20), l2Token: "0x" + "01".repeat(32) } as OxideEnvTuple
const current = { portal: "0x" + "aa".repeat(20), l2Token: "0x" + "02".repeat(32) } as OxideEnvTuple
const QUOTE = { movable: 7n, stranded: 0n, waiting: 0n }
const ask = (over: Partial<OldVersionAsk> = {}): OldVersionAsk => ({
  handle: "taga",
  source,
  destination: current,
  current,
  recoveryOnly: true,
  quoting: true,
  ...over,
})
type Built = Awaited<ReturnType<OldVersionMigration>>
/** A migration whose service answers `service`, and whose holdings read answers `holdings`. */
const migration = (
  service: Partial<Built["service"]> = {},
  holdings: Built["holdings"] = async () => true,
): Built => ({
  holdings,
  service: {
    quote: async () => QUOTE,
    needsMigration: async () => false,
    consentApprovals: async () => 1,
    ...service,
  },
})
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** The reads over `migrate`, on a test page's queries. */
function reads(migrate: OldVersionMigration) {
  const own = {
    wallet: fixed("wallet", {}),
    account: fixed("account", {}),
    contractService: fixed("contractService", {}),
    token: fixed("token", {}),
  } as never
  const query: QueryFactory = openTestSession().page.query
  return oldVersionReads(query, own, migrate)
}

describe("an old version's read", () => {
  it("takes what the source holds from the run's holdings callback", async () => {
    const { quote } = reads(async (params) =>
      migration({}, async () => {
        params.holdings!({ amount: 5n, anchor: 3 })
        return true
      }),
    )
    await expect(quote(ask()).read()).resolves.toEqual({
      held: { amount: 5n, anchor: 3 },
      unread: false,
      quote: QUOTE,
      quoteFailed: false,
    })
  })

  it("reads the holdings as unread when the source can't say", async () => {
    const { quote } = reads(async () => migration({}, async () => false))
    await expect(quote(ask()).read()).resolves.toMatchObject({ unread: true, quoteFailed: false })
  })

  it("reads a quote that fails as unread and failed", async () => {
    const { quote } = reads(async () =>
      migration({
        quote: async () => {
          throw new Error("source node down")
        },
      }),
    )
    await expect(quote(ask()).read()).resolves.toEqual({ unread: true, quoteFailed: true })
  })

  it("asks no quote of a source holding no funds", async () => {
    let quoted = 0
    const { quote } = reads(async () => migration({ quote: async () => (quoted++, QUOTE) }))
    await expect(quote(ask({ quoting: false })).read()).resolves.toEqual({
      unread: false,
      quoteFailed: false,
    })
    expect(quoted).toBe(0)
  })
})

describe("a load a refresh drops", () => {
  /** Each migration waits for its build to be let go. */
  const gated = (service: Partial<Built["service"]>) => {
    const builds: (() => void)[] = []
    const migrate: OldVersionMigration = async () => {
      await new Promise<void>((resolve) => builds.push(resolve))
      return migration(service)
    }
    return { builds, migrate }
  }

  it("asks nothing of the registration check once its build lands", async () => {
    let asked = 0
    const { builds, migrate } = gated({ needsMigration: async () => (asked++, true) })
    const entry = reads(migrate).registration("taga", current)
    const answered = entry.read()
    await settle()
    entry.refresh()
    await settle()
    for (const build of builds) build()
    await expect(answered).resolves.toBe(true)
    await settle()
    expect(asked).toBe(1)
  })

  it("asks nothing of the approvals once its build lands", async () => {
    let asked = 0
    const { builds, migrate } = gated({ consentApprovals: async () => (asked++, 1) })
    const entry = reads(migrate).approvals("taga", current, 1)
    const answered = entry.read()
    await settle()
    entry.refresh()
    await settle()
    for (const build of builds) build()
    await expect(answered).resolves.toBe(1)
    await settle()
    expect(asked).toBe(1)
  })
})
