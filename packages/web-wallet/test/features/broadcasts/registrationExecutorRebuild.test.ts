// @vitest-environment node
/**
 * What a registration's executor does without the payload its session signed: it signs a new one, or
 * moves a retired address to the one the deployment derives.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { toHex, type Address, type PublicClient } from "viem"
import type { PendingRegistrationRecord } from "@obsidion/front-core"
import type {
  RegistrationBroadcastStores,
  RegistrationRebuildFront,
} from "@obsidion/wallet-features/flows/broadcasts/registrationExecutor"
import { assignReads } from "../../support/fakeReads"
import { closeTestSession } from "../../support/page"
import {
  CLAIM_NONCE,
  DAI,
  owing,
  SIPA,
  TUPLE,
  WAITS_ON_RELAY,
} from "../../support/registrationBroadcasts"
import { pendingRecord, storedRegistration } from "../../support/registrationFixtures"

const RENEWED = `0x${"d7".repeat(20)}` as Address
const CONTRACT = `0x${"c0".repeat(20)}` as Address
/** L1 as the deployment answers it: its controller sweeps from its factory, which mints `address`. */
const deploymentAt = (address: Address) => ({
  tuple: { ...TUPLE, registry: CONTRACT },
  env: {
    registry: CONTRACT,
    factory: CONTRACT,
    entryPoint: CONTRACT,
    ensDomain: TUPLE.ensDomain,
    resolverOperator: CONTRACT,
    rollupVersion: 1n,
    l1ChainId: 1,
    feeToken: DAI,
    namePortalRecipient: `0x${"00".repeat(32)}`,
  },
  publicClient: {
    getCode: async () => undefined,
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === "predictSIPA") return address
      if (functionName === "isRegistrationFactory") return true
      return functionName.startsWith("R1_INSTALL") ? 100_000n : CONTRACT
    },
  } as unknown as PublicClient,
})

/** A front whose rebuild finds the keys' own account, and nothing at the address. */
const rebuilding = ({ registrations }: Pick<RegistrationBroadcastStores, "registrations">) =>
  ({
    askRules: {},
    detectionDeps: async () => ({
      env: deploymentAt(SIPA).env,
      l1: {
        predictAccountAddress: async () => pendingRecord().account,
        readAccountMetadataRegistry: async () => CONTRACT,
        getCode: async () => undefined,
      },
      registrations,
      deposits: {
        readSweeps: async () => [],
        readBalance: async () => 0n,
        scheduleFee: async () => BigInt(pendingRecord().fee),
      },
      close: async () => {},
      turn: <T>(work: () => Promise<T>) => work(),
    }),
  } as unknown as RegistrationRebuildFront)

afterEach(async () => {
  vi.unstubAllGlobals()
  await closeTestSession()
})

describe("a registration whose session no longer holds its payload", () => {
  it("signs its claim again once, however long it waits for a receipt", async () => {
    const { send, signed, asked, batches, session } = await owing({
      posted: true,
      held: [DAI],
      payload: null,
      receipt: () => Response.json({ error: "full", reason: "receipts_full" }, { status: 503 }),
      front: rebuilding,
    })
    assignReads(session.page.chain, { oxideEnv: () => deploymentAt(SIPA) })

    for (let ask = 1; ask <= 3; ask++) {
      expect(await send()).toEqual(WAITS_ON_RELAY)
      expect(asked).toHaveLength(ask)
    }

    expect(signed).toEqual([toHex(CLAIM_NONCE, { size: 32 })])
    expect(batches()).toEqual([])
  })
})

describe("a retired registration address", () => {
  it("ends its job once funds reached it, with the wallet locked and nothing rebuilt", async () => {
    const { send, batches } = await owing({
      held: [DAI],
      posted: true,
      locked: true,
      over: { retiredAt: 5, fundedAt: 4 },
    })

    await expect(send()).rejects.toMatchObject({ code: "deposit.addressRetired" })
    expect(batches()).toEqual([])
    expect(await storedRegistration(SIPA)).toMatchObject({
      phase: "awaiting_deposit",
      retiredAt: 5,
      retries: 0,
    })
  })

  it("moves to the address the deployment derives while it holds nothing, and ends its job", async () => {
    // The session still holds a payload it signed for the retired address, with a live claim.
    const { send, batches, session } = await owing({
      posted: true,
      over: { retiredAt: 5 },
      front: rebuilding,
    })
    assignReads(session.page.chain, { oxideEnv: () => deploymentAt(RENEWED) })

    await expect(send()).rejects.toMatchObject({ code: "deposit.addressRetired" })

    expect(batches()).toEqual([])
    expect(await storedRegistration(SIPA)).toMatchObject({ phase: "replaced" })
    expect(await storedRegistration(RENEWED)).toMatchObject({
      phase: "awaiting_deposit",
      broadcast: false,
      tag: pendingRecord().tag,
      fee: pendingRecord().fee,
    })
    expect((await session.sipaDeposits.get(RENEWED))?.broadcast).toMatchObject({
      kind: "registration",
      state: "queued",
    })
  })

  /** A record whose predecessor spent the account's broadcast rail. */
  const SPENT = { replaced: { sipaAddress: RENEWED, refunded: false, broadcastSpent: true } }

  it.each<[string, Partial<PendingRegistrationRecord>, boolean]>([
    ["ends the job of an address whose rail was spent", SPENT, true],
    [
      "keeps it for a retired one, whose renewal rides another rail",
      { ...SPENT, retiredAt: 5 },
      false,
    ],
  ])("%s", async (_, over, ended) => {
    const { send } = await owing({ locked: true, over })

    const sent = send()
    if (ended) await expect(sent).rejects.toMatchObject({ code: "deposit.addressRetired" })
    else expect(await sent).toMatchObject({ deferred: { wait: "unlock" } })
  })
})
