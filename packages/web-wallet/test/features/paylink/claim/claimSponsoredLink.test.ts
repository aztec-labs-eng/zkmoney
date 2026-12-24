// @vitest-environment node
// The release request hashes its selectors in one realm, which jsdom splits.
/**
 * A sponsored link's claim into the account: the one budget its preparation runs on, the
 * registration burn a funding claim adds, and what a refused send or a closed window leaves.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import { WalletError } from "@obsidion/core/errors"
import { fixed, paylinkWindowRevert, registrationPendingError } from "@obsidion/front-core"
import { errorCatalog } from "@obsidion/wallet-features/errorCatalog"
import catalogCopy from "@obsidion/wallet-features/errorCatalog.copy"
import { broadcastOperation } from "@obsidion/wallet-features/flows/broadcasts/broadcastOperation"
import {
  claimSponsoredLink,
  PUBLISH_SETTLE_MS,
} from "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
import { claimWindowRevertCode } from "@obsidion/wallet-features/paylink/claimWindowRevert"
import { errorMessage } from "../../../../src/errors/catalog"
import { operationEntry, operationRecord, testOperations } from "../../../support/operations"
import {
  dai,
  pendingRecord,
  seedRegistration,
  seedRegistrationRail,
  ticketBoundTerms,
} from "../../../support/registrationFixtures"
import { forceSipaDeposit } from "../../../support/sipaDeposits"
import { closeLinkSession, deps, openLinkSession, VOUCHER, withdrawals } from "./linkClaimSession"
import { activeNote, escrow, L2_TX, noteRead, sends } from "./linkSdkFakes"

vi.mock("@obsidion/sdk", async (load) => (await import("./linkSdkFakes")).sdkFakes(load)) // debt-check-ignore: moved from claimLinkToL1.test.ts with its cases; fakes the sdk's link service, not a wallet module

beforeEach(openLinkSession)
afterEach(closeLinkSession)

describe("a sponsored claim's preparation", () => {
  afterEach(() => {
    noteRead.hangs = false
    noteRead.failsAfterMs = 0
    noteRead.note = undefined
    vi.useRealTimers()
  })

  it("gives up once its budget runs out, before anything is sent", async () => {
    vi.useFakeTimers()
    noteRead.hangs = true
    const d = deps()
    Object.assign((d as unknown as { session: { page: object } }).session.page, {
      now: () => Date.now(),
    })
    let settled = false
    const claim = claimSponsoredLink(d, "frag").catch((e: unknown) => e)
    void claim.then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(109_000)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await claim).toMatchObject({ cause: { code: "timeout" } })
    expect(sends.claimSponsoredPaylink).not.toHaveBeenCalled()
  })

  it("says the claim took too long once its budget runs out", async () => {
    vi.useFakeTimers()
    noteRead.hangs = true
    const d = deps()
    Object.assign((d as unknown as { session: { page: object } }).session.page, {
      now: () => Date.now(),
    })
    const claim = claimSponsoredLink(d, "frag").catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(111_000)
    const failure = await claim
    expect(failure).toMatchObject({ code: "paylink.claimTimedOut" })
    expect(errorMessage(failure)).toBe(catalogCopy["paylink.claimTimedOut"])
  })

  it("gives every step what is left of one budget", async () => {
    vi.useFakeTimers()
    noteRead.failsAfterMs = 100_000
    const d = deps()
    const { page } = (d as unknown as { session: { page: { sponsors: object } } }).session
    Object.assign(page, { now: () => Date.now() })
    Object.assign(page.sponsors, { context: () => new Promise<never>(() => {}) })
    let settled = false
    const claim = claimSponsoredLink(d, "frag").catch((e: unknown) => e)
    void claim.then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(109_000)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await claim).toMatchObject({ cause: { code: "timeout" } })
  })

  it("starts no step once a slow payout has spent the budget", async () => {
    vi.useFakeTimers()
    noteRead.failsAfterMs = 100_000
    const d = deps()
    const { session } = d as unknown as { session: { page: object } }
    Object.assign(session.page, { now: () => Date.now() })
    Object.assign(session, {
      token: fixed("token", {
        fetchTokenInformation: () =>
          new Promise((resolve) =>
            setTimeout(() => resolve({ symbol: "DAI", decimals: 18 }), 15_000),
          ),
      }),
    })
    const claim = claimSponsoredLink(d, "frag").catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(await claim).toMatchObject({ cause: { code: "timeout" } })
    expect(sends.claimSponsoredPaylink).not.toHaveBeenCalled()
  })

  it("leaves a registration's broadcast to retry once it outlasts the publish wait", async () => {
    const registration = pendingRecord({ broadcast: false, terms: ticketBoundTerms() })
    await seedRegistration(registration)
    await seedRegistrationRail(registration, { phase: "broadcast" })
    // An earlier page sent it: its Operation holds the hash.
    const source = { type: "registration", account: registration.account } as const
    const operations = testOperations()
    await operations.begin({
      operationId: "publish",
      ...broadcastOperation({ source }),
      resumable: true,
    })
    await operations.apply("publish", { type: "sent", txHash: L2_TX })
    operations.release("publish")
    await forceSipaDeposit(registration.sipaAddress, {
      broadcast: {
        kind: "registration",
        source,
        state: "sent",
        operationId: "publish",
        createdAt: 1,
        failures: 0,
      },
    })
    noteRead.note = activeNote(escrow.amount)
    vi.useFakeTimers()
    const d = deps()
    const { session } = d as unknown as { session: { page: { sponsors: object } } }
    Object.assign(session.page, { now: () => Date.now() })
    Object.assign(session.page.sponsors, {
      rail: async () => ({ sponsor: VOUCHER }),
    })
    Object.assign(session, {
      account: fixed("account", { getAddress: () => ({ toString: () => registration.l2Address }) }),
    })
    let settled = false
    const claim = claimSponsoredLink(d, "frag", undefined, { fundRegistration: true }).catch(
      (e: unknown) => e,
    )
    void claim.then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(PUBLISH_SETTLE_MS - 1_000)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await claim).toMatchObject({ code: "registration.publishUnsettled" })
    expect(sends.claimSponsoredPaylink).not.toHaveBeenCalled()
  })

  it("fails with the unpublished registration's words while its broadcast waits for an unlock", async () => {
    const registration = pendingRecord({ broadcast: false, terms: ticketBoundTerms() })
    await seedRegistration(registration)
    await seedRegistrationRail(registration, { phase: "broadcast" })
    noteRead.note = activeNote(escrow.amount)
    const d = deps()
    const { session } = d as unknown as { session: { page: { sponsors: object } } }
    Object.assign(session.page, { now: () => Date.now() })
    Object.assign(session.page.sponsors, {
      rail: async () => ({ sponsor: VOUCHER }),
    })
    Object.assign(session, {
      account: fixed("account", { getAddress: () => ({ toString: () => registration.l2Address }) }),
      // A locked wallet: the broadcast cannot be built yet.
      auth: { sessionKeys: async () => undefined },
    })
    const failure = await claimSponsoredLink(d, "frag", undefined, {
      fundRegistration: true,
    }).catch((e: unknown) => e)
    expect(failure).toMatchObject({ code: "registration.fundingUnpublished" })
    expect(errorMessage(failure)).toBe(catalogCopy["registration.fundingUnpublished"])
    expect(sends.claimSponsoredPaylink).not.toHaveBeenCalled()
  })

  it("fails with a step's own error inside the budget", async () => {
    const refused = registrationPendingError({ pending: "message" })
    const d = deps()
    const { page } = (d as unknown as { session: { page: { sponsors: object } } }).session
    Object.assign(page, { now: () => Date.now() })
    Object.assign(page.sponsors, { context: () => Promise.reject(refused) })
    expect(await claimSponsoredLink(d, "frag").catch((e: unknown) => e)).toMatchObject({
      code: "paylink.voucherUnread",
    })
  })
})

describe("a funding claim whose send a passkey refuses", () => {
  afterEach(() => {
    noteRead.note = undefined
  })

  it("fails the registration's burn as withdrawal.failed, the refusal's code kept as the detail", async () => {
    const registration = pendingRecord({ terms: ticketBoundTerms() })
    await seedRegistration(registration)
    noteRead.note = activeNote(escrow.amount)
    const d = deps({ getTxReceipt: async () => ({ status: TxStatus.PENDING }) })
    const { session } = d as unknown as { session: { page: { sponsors: object } } }
    Object.assign(session.page.sponsors, {
      rail: async () => ({ sponsor: VOUCHER }),
    })
    Object.assign(session, {
      account: fixed("account", { getAddress: () => ({ toString: () => registration.l2Address }) }),
    })
    sends.claimSponsoredPaylink.mockRejectedValueOnce(new WalletError("passkey.relatedOrigin"))

    await claimSponsoredLink(d, "frag", undefined, { fundRegistration: true }).catch(() => {})

    const burns = withdrawals()
      .list.get()
      .records.filter((r) => r.intent === "registration")
    expect(burns).toHaveLength(1)
    expect(burns[0]).toMatchObject({
      phase: "failed",
      failure: { code: "withdrawal.failed", detail: "passkey.relatedOrigin" },
    })
  })
})

describe("a funding claim's registration burn", () => {
  afterEach(() => {
    noteRead.note = undefined
  })

  it("keeps the gross it burns and the return the sweep sends back", async () => {
    // 0.50 fee over a 0.15 minimum: the address gets 0.65 and sends 0.15 back.
    const registration = pendingRecord({
      terms: ticketBoundTerms({ minDeposit: String(dai(0.15)) }),
    })
    await seedRegistration(registration)
    noteRead.note = activeNote(escrow.amount)
    const d = deps({ getTxReceipt: async () => ({ status: TxStatus.PENDING }) })
    const { session } = d as unknown as { session: { page: { sponsors: object } } }
    Object.assign(session.page.sponsors, {
      rail: async () => ({ sponsor: VOUCHER }),
    })
    Object.assign(session, {
      account: fixed("account", { getAddress: () => ({ toString: () => registration.l2Address }) }),
    })
    sends.claimSponsoredPaylink.mockRejectedValueOnce(new WalletError("passkey.relatedOrigin"))

    await claimSponsoredLink(d, "frag", undefined, { fundRegistration: true }).catch(() => {})

    const [burn] = withdrawals()
      .list.get()
      .records.filter((r) => r.intent === "registration")
    expect(burn?.returned).toBe(String(dai(0.15)))
    expect(BigInt(burn!.rawAmount!)).toBeGreaterThan(dai(0.65))
  })
})

describe("a claim its link's window refuses", () => {
  const node = { getTxReceipt: async () => ({ status: TxStatus.PENDING }) }

  it.each([
    ["Assertion failed: window not open", "paylink.windowNotOpen"],
    ["Invalid expiration timestamp", "paylink.windowClosed"],
  ] as const)(
    "fails with %j as %s, which its record keeps and the bell words",
    async (text, code) => {
      sends.claimSponsoredPaylink.mockImplementationOnce(
        async (_params: unknown, _sponsor: unknown, { operationId }: { operationId: string }) => {
          await testOperations().apply(operationId, { type: "handedOff", at: Date.now() })
          throw new Error(text)
        },
      )
      const err = await claimSponsoredLink(deps(node), "frag").catch((e: unknown) => e)
      expect(err).toMatchObject({ code, cause: { message: text } })
      expect(claimWindowRevertCode(paylinkWindowRevert(err))).toBe(code)
      const { operationId } = sends.claimSponsoredPaylink.mock.lastCall![2] as {
        operationId: string
      }
      const record = operationRecord(operationId)!
      expect(record).toMatchObject({ flow: "paylink-claim", state: "failed", failure: { code } })
      expect(operationEntry(record)).toMatchObject({ description: errorCatalog[code].words })
    },
  )
})
