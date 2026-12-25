/** The verify sheet's entries, and what an account's reads make of its withdrawal limit. */
import { act, createElement } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { formatUnits, parseUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { HeldCredential } from "@obsidion/sdk"
import { useVerifiedWithdrawalLimit } from "@obsidion/wallet-features/flows/useVerifiedWithdrawalLimit"
import { useVerifyEntry } from "@obsidion/wallet-features/flows/useVerifyEntry"
import { formatPublicLimit } from "@obsidion/wallet-features/limits/publicLimitWords"
import { DEMO_TX_AMOUNT_CAP } from "../../../src/dev/fakeL1Rpc"
import { singleToken } from "../../support/depositTokens"
import { assignReads } from "../../support/fakeReads"
import { closeTestSession, defaultConfig, pageRoot } from "../../support/page"
import { LIMIT } from "../../support/publicLimit"
import { answered, testQuery } from "../../support/query"
import { openTestSession } from "../../support/session"
import {
  tierAt,
  VERIFIED_PROFILE,
  VERIFIED_ROUTES,
  VERIFIED_TOKEN,
} from "../../support/verifiedDeployment"

const PUBLISHED = parseUnits(String(LIMIT), DEFAULT_DECIMALS)
const { portal, l2Token, verification } = VERIFIED_ROUTES.bridge
const TIER = BigInt(verification.depositLimit)
/** A sponsor that carries more messages than the tier's limit takes. */
const AMPLE = Number(TIER / DEMO_TX_AMOUNT_CAP) + 1

const failed = async () => {
  throw new Error("node down")
}

const unanswered = () => new Promise<never>(() => {})
const holds = async () => ({ validUntil: Math.floor(Date.now() / 1000) + 86_400 })

/**
 * An account's entries and withdrawal limit, live, under a tier of `tier` and what its reads answer,
 * for a view that quotes a withdrawal or one that only names the limit.
 */
async function shown({
  tier = TIER,
  credential = async () => null,
  capacity = async () => AMPLE,
  networkMax = async () => DEMO_TX_AMOUNT_CAP,
  mainPortal = portal,
  quotes = true,
}: {
  tier?: bigint
  credential?: () => Promise<HeldCredential | null>
  capacity?: () => Promise<number>
  networkMax?: () => Promise<bigint>
  mainPortal?: string
  quotes?: boolean
}) {
  const reads = { credential, capacity }
  const query = testQuery()
  const held = query<[], HeldCredential | null>("credential", { load: () => reads.credential() })()
  const carried = query<[], number>("capacity", { load: () => reads.capacity() })()
  const session = openTestSession({
    config: {
      ...defaultConfig,
      features: { ...defaultConfig.features, verifiedDeposits: VERIFIED_PROFILE },
    },
    accountRecord: {},
    credential: held,
    withdrawalCapacity: carried,
    railPending: answered(false),
  })
  const tokens = answered(singleToken(VERIFIED_TOKEN))
  Object.assign(session.page, { depositTokens: () => tokens })
  assignReads(session.page.chain, {
    currentTxAmountCap: networkMax,
    oxideDeployment: () => tierAt(tier),
    oxideTuple: () => ({ portal: mainPortal, l2Token, token: VERIFIED_TOKEN }),
  })
  const now = {} as {
    deposit: ReturnType<typeof useVerifyEntry>
    withdrawal: ReturnType<typeof useVerifyEntry>
    limit: ReturnType<typeof useVerifiedWithdrawalLimit>["limit"]
  }
  const Probe = () => {
    const { reads, limit } = useVerifiedWithdrawalLimit(session, { quotes })
    now.limit = limit
    now.deposit = useVerifyEntry(session, VERIFIED_TOKEN)
    now.withdrawal = useVerifyEntry(session, VERIFIED_TOKEN, reads)
    return null
  }
  const root = pageRoot(document.createElement("div"))
  await act(async () => root.render(createElement(Probe)))
  await vi.waitFor(() => expect(now.deposit).not.toBeNull())
  unmount = () => act(async () => root.unmount())
  return { now, reads, held, capacity: carried }
}

let unmount = async () => {}
afterEach(async () => {
  await unmount()
  closeTestSession()
})

describe("whether a credential raises a withdrawal's limit", () => {
  it.each([
    ["not under the published limit", PUBLISHED / 2n, false],
    ["not at it", PUBLISHED, false],
    ["over it", TIER, true],
  ])("follows the tier: %s", async (_case, tier, raises) => {
    const { now } = await shown({ tier })
    await vi.waitFor(() => expect(now.withdrawal?.raisesWithdrawal).toBe(raises))
  })

  it.each([
    ["over the published limit", TIER, true],
    ["less than a cent over it", PUBLISHED + 1n, false],
  ])("follows a tier %s while the capacity cannot be read", async (_case, tier, raises) => {
    const { now } = await shown({ tier, capacity: failed })
    expect(now.withdrawal?.raisesWithdrawal).toBe(raises)
  })

  it("does not, for Main on another portal than the route's", async () => {
    const { now } = await shown({ mainPortal: VERIFIED_ROUTES.sipaFactory })
    await vi.waitFor(() => expect(now.limit).toEqual({ atomic: PUBLISHED, raised: false }))
    expect(now.withdrawal).toMatchObject({ raisesWithdrawal: false, doneNote: undefined })
  })
})

describe("the figures the verify sheet names once it is done", () => {
  const figure = (atomic: bigint) => formatPublicLimit(formatUnits(atomic, DEFAULT_DECIMALS))
  const figuresIn = (note: string | undefined) => note?.match(/\$[\d,.]*\d/g) ?? []

  it.each([
    ["the tier's limit, where the messages carry it", AMPLE, TIER],
    ["one message's maximum on a sponsor that carries one", 1, DEMO_TX_AMOUNT_CAP],
  ])("are %s, then the published limit", async (_case, capacity, limit) => {
    const { now } = await shown({ capacity: async () => capacity })
    await vi.waitFor(() =>
      expect(figuresIn(now.withdrawal?.doneNote)).toEqual([figure(limit), figure(PUBLISHED)]),
    )
  })

  it.each([
    ["the capacity", { capacity: failed }],
    ["the network's maximum", { networkMax: unanswered }],
  ])("are none while %s is unread, though the limit is higher", async (_case, unread) => {
    const { now } = await shown(unread)
    expect(now.withdrawal?.doneNote).toBeDefined()
    expect(figuresIn(now.withdrawal?.doneNote)).toEqual([])
  })

  it("go with the whole note once a read says that nothing is raised", async () => {
    const { now, reads, capacity } = await shown({ networkMax: async () => PUBLISHED })
    await vi.waitFor(() => expect(figuresIn(now.withdrawal?.doneNote)).toHaveLength(2))
    reads.capacity = async () => 1
    await act(async () => capacity.refresh())
    await vi.waitFor(() => expect(now.withdrawal?.raisesWithdrawal).toBe(false))
    expect(now.withdrawal?.doneNote).toBeUndefined()
  })
})

describe("an account's withdrawal limit", () => {
  it.each([
    ["the published one with no credential", async () => null, AMPLE, PUBLISHED, false],
    ["its tier's, where the messages carry it", holds, AMPLE, TIER, true],
    ["one message's maximum on a sponsor that carries one", holds, 1, DEMO_TX_AMOUNT_CAP, true],
  ])("is %s", async (_case, credential, capacity, atomic, raised) => {
    const { now } = await shown({ credential, capacity: async () => capacity })
    await vi.waitFor(() => expect(now.limit).toEqual({ atomic, raised }))
  })

  it("is unread for a held tier while the capacity cannot be read", async () => {
    const { now } = await shown({ credential: holds, capacity: failed })
    await vi.waitFor(() => expect(now.limit).toBe("unread"))
  })

  it.each([
    ["a held higher tier", holds, TIER, "ready"],
    ["no credential", async () => null, TIER, "pending"],
    ["a held tier at the published limit", holds, PUBLISHED, "pending"],
  ])(
    "takes the capacity's reads only for a higher tier: %s",
    async (_case, credential, tier, status) => {
      const { now, capacity } = await shown({ credential, tier, quotes: false })
      const raised = status === "ready"
      await vi.waitFor(() =>
        expect(now.limit).toEqual({ atomic: raised ? tier : PUBLISHED, raised }),
      )
      expect(capacity.get().status).toBe(status)
    },
  )
})

it("keeps the entry while the credential is read again, and confirms only a good read", async () => {
  const { now, reads, held } = await shown({})
  const standing = { kind: "none" }
  await vi.waitFor(() => expect(now.withdrawal).toMatchObject({ standing, confirmed: true }))

  let fail = () => {}
  reads.credential = () => new Promise((_resolve, reject) => (fail = () => reject(new Error("x"))))
  await act(async () => held.refresh())
  expect(now.withdrawal).toMatchObject({ standing, confirmed: false })
  await act(async () => fail())
  expect(held.get()).toMatchObject({ refreshing: false })
  expect(now.withdrawal).toMatchObject({ standing, confirmed: false })

  reads.credential = async () => null
  await act(async () => held.refresh())
  await vi.waitFor(() => expect(now.withdrawal).toMatchObject({ standing, confirmed: true }))
})
