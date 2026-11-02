/**
 * What the sponsored create, claim and refund glue saves: each send's row, and a created link's
 * record beside its funding row, read here as the views read them.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { testPage, testCore } from "../../support/page"
import { PaylinkActionEnum } from "@obsidion/sdk"
import {
  TxInFlightError,
  linkId,
  linkedActivity,
  sweepLinks,
  type Activity,
  type PaylinkTransaction,
} from "@obsidion/front-core"
import {
  activeNamespace,
  closeSession,
  session,
  switchSession,
} from "../../../src/session/session"
import { pageSessionDeps } from "../../../src/app/sessionDeps"
import { walletStorage } from "../../../src/platform/storage/walletStorage"
import {
  failPaylinkRow,
  finishPaylinkRow,
  markLinkRefunded,
  paylinkFailure,
  saveLinkTxHash,
  savePreparedLink,
  saveRefundSubmitted,
  startPaylinkRow,
  type SponsoredPaylinkDeps,
} from "../../../src/features/paylink/sponsoredPaylink"
import { testWalletDbs } from "../../support/fakeWalletDb"

const TX_HASH = `0x${"ab".repeat(32)}`
const ACCOUNT = `0x${"22".repeat(32)}`
const TOKEN_ADDR = `0x${"33".repeat(32)}`
const SECRET = `0x${"44".repeat(32)}`

/** A display amount at the token's 6 decimals. */
const usd = (human: number) => ({ atomic: BigInt(human) * 10n ** 6n, human })

const deps = {
  wallet: { networkId: "0xnet" },
  tokenService: {
    fetchTokenInformation: async () => ({
      address: TOKEN_ADDR,
      name: "DAI",
      symbol: "DAI",
      decimals: 6,
    }),
  },
  account: { getAddress: () => ({ toString: () => ACCOUNT }) },
} as unknown as SponsoredPaylinkDeps

/** The rows once every background write has landed, each link on its funding row. */
async function savedRows() {
  await walletStorage.flush()
  return (await linkedActivity(store, session().paylinks)) as PaylinkTransaction[]
}

const FIELDS = {
  payToEmailSecret: SECRET,
  paylink: "https://x/l#f",
  fallbackSecret: `0x${"55".repeat(32)}`,
  fromClaimable: 0,
  untilClaimable: 1234,
}

/** A create past its submit boundary: its row and its link hold the hash. */
async function sentLink(flavor: "direct" | "email" = "direct") {
  const { operationId } = await startPaylinkRow(
    session(),
    deps,
    "paylink-create",
    PaylinkActionEnum.PAY,
    usd(25),
    { flavor },
  )
  await savePreparedLink(session(), operationId, FIELDS)
  await saveLinkTxHash(session(), operationId)(TX_HASH)
  return operationId
}

const refundRow = () =>
  startPaylinkRow(session(), deps, "paylink-refund", PaylinkActionEnum.CLAIM_BACK, usd(25))

let store: Activity

beforeEach(() => {
  store = switchSession(activeNamespace(testCore().device), pageSessionDeps(testPage())).activity
})
afterEach(closeSession)

describe("paylink activity rows", () => {
  it("create: a pending row, its prepared link, then the settled link with its hash", async () => {
    const { operationId } = await startPaylinkRow(
      session(),
      deps,
      "paylink-create",
      PaylinkActionEnum.PAY,
      usd(25),
    )
    let [row] = await savedRows()
    expect(row).toMatchObject({ status: "pending", emailPaymentAction: PaylinkActionEnum.PAY })
    expect(row).toMatchObject({ flavor: "direct", kind: "paylink-create" })
    expect(row.obsidionAccountAddress).toBe(ACCOUNT)
    expect(row.token?.amount).toBe(25)

    await savePreparedLink(session(), operationId, FIELDS)
    await saveLinkTxHash(session(), operationId)(TX_HASH)
    await finishPaylinkRow(session(), operationId, TX_HASH, "https://wallet.example/link#frag")
    ;[row] = await savedRows()
    expect(row).toMatchObject({ status: "success", txHash: TX_HASH, untilClaimable: 1234 })
    expect(row.paylink).toBe("https://wallet.example/link#frag")
    expect(await store.get(operationId)).not.toHaveProperty("payToEmailSecret")
  })

  it("never saves a create's hash without its link, nor on one record alone", async () => {
    const { operationId } = await startPaylinkRow(
      session(),
      deps,
      "paylink-create",
      PaylinkActionEnum.PAY,
      usd(25),
    )
    await expect(saveLinkTxHash(session(), operationId)(TX_HASH)).rejects.toMatchObject({ code: "invariant" })
    expect((await store.get(operationId))?.txHash).toBe("")
  })

  it("cancel: the refund folds into the creator's link, which carries both hashes", async () => {
    const createId = await sentLink()
    await finishPaylinkRow(session(), createId, TX_HASH, "https://x/l#tx")
    const { operationId: backId } = await refundRow()
    const refundHash = `0x${"ef".repeat(32)}`
    await finishPaylinkRow(session(), backId, refundHash)
    await markLinkRefunded(session(), SECRET, "direct", ACCOUNT, refundHash, "cancel")

    const rows = await savedRows()
    const back = rows.find((r) => r.emailPaymentAction === PaylinkActionEnum.CLAIM_BACK)!
    const create = rows.find((r) => r.emailPaymentAction === PaylinkActionEnum.PAY)!
    expect(back).toMatchObject({ status: "success", kind: "paylink-refund" })
    expect(create).toMatchObject({ isRefunded: true, refundTxHash: refundHash })
    // Scrubbed with the refund: the link can never be claimed again.
    expect(create.paylink).toBeUndefined()
  })

  // ULT-876: past the submit boundary the tx may still land, so a rejection is not a failed row —
  // and the caller has to learn that too, or its screen offers to send the same operation again.
  it("leaves the row alone and surfaces the in-flight hash when the tx reached the node", async () => {
    const { operationId } = await startPaylinkRow(
      session(),
      deps,
      "paylink-create",
      PaylinkActionEnum.PAY,
      usd(5),
    )
    const rejection = new Error("socket closed")
    const submission = { survived: async () => TX_HASH as `0x${string}` }
    const surfaced = await paylinkFailure(session(), operationId, rejection, submission, {} as never)
    expect(surfaced).toBeInstanceOf(TxInFlightError)
    expect(surfaced).toMatchObject({
      txHash: TX_HASH,
      message: rejection.message,
      cause: rejection,
    })
    const [row] = await savedRows()
    expect(row.status).not.toBe("failed")
  })

  it("does not remove or scrub a paylink that already has a transaction hash", async () => {
    const operationId = await sentLink()
    await failPaylinkRow(session(), operationId, new DOMException("Aborted", "AbortError"))
    expect(await savedRows()).toMatchObject([{ txHash: TX_HASH, paylink: FIELDS.paylink }])
  })

  it("drops the row and its unsent link when the passkey closes before submit", async () => {
    const { operationId } = await startPaylinkRow(
      session(),
      deps,
      "paylink-create",
      PaylinkActionEnum.PAY,
      usd(5),
    )
    await savePreparedLink(session(), operationId, FIELDS)
    await failPaylinkRow(session(), operationId, new DOMException("Aborted", "AbortError"))
    expect(await savedRows()).toEqual([])
    expect(await session().paylinks.get(linkId("direct", SECRET))).toBeUndefined()
  })

  // The tab closes after the refund reaches the node: no finish, no refunded flag, only the hash.
  it("a refund submitted before a reload is never read as a recipient's claim", async () => {
    const createId = await sentLink()
    await finishPaylinkRow(session(), createId, TX_HASH, FIELDS.paylink)
    const { operationId: refundId } = await refundRow()
    await saveRefundSubmitted(session(), refundId, SECRET, "direct", ACCOUNT, `0x${"ef".repeat(32)}`, "cancel")

    const spent = async (rows: readonly { txHash: string }[]) =>
      new Map(rows.map((r) => [r.txHash, true]))
    await walletStorage.flush()
    const { paylinks, activity } = session()
    await sweepLinks({ checkSpent: spent, links: paylinks, activity }, "0xnet")

    const create = (await savedRows()).find((r) => r.emailPaymentAction === PaylinkActionEnum.PAY)!
    expect(create.isClaimed).toBeFalsy()
    expect(create.refundTxHash).toBe(`0x${"ef".repeat(32)}`)
  })

  describe("a prepared link", () => {
    it("rejects when its save fails, so the flow stops before it signs", async () => {
      const { operationId } = await startPaylinkRow(
        session(),
        deps,
        "paylink-create",
        PaylinkActionEnum.PAY,
        usd(25),
      )
      testWalletDbs().onApply = (_version, ops) => {
        if (ops.some(([, value]) => value?.includes(SECRET))) throw new Error("disk full")
      }
      await expect(savePreparedLink(session(), operationId, FIELDS)).rejects.toThrow("disk full")
      expect(await session().paylinks.get(linkId("direct", SECRET))).toBeUndefined()
    })
  })

  describe("a submitted refund's hash", () => {
    const REFUND_HASH = `0x${"ef".repeat(32)}`

    it("never lands on the refund row without the creator link's stamp", async () => {
      const createId = await sentLink()
      await finishPaylinkRow(session(), createId, TX_HASH, FIELDS.paylink)
      await walletStorage.flush()
      const { operationId: refundId } = await refundRow()
      testWalletDbs().onApply = (_version, ops) => {
        if (ops.some(([, value]) => value?.includes('"refundTxHash"'))) throw new Error("disk full")
      }
      await expect(
        saveRefundSubmitted(session(), refundId, SECRET, "direct", ACCOUNT, REFUND_HASH, "cancel"),
      ).rejects.toThrow("disk full")
      await walletStorage.flush().catch(() => {})

      expect((await store.get(refundId))?.txHash).toBe("")
      const [create] = (await savedRows()).filter((r) => r.payToEmailSecret)
      expect(create.refundTxHash).toBeUndefined()
    })

    it("needs the refund's own row, and a link this device never made", async () => {
      await expect(
        saveRefundSubmitted(session(), "missing", SECRET, "direct", ACCOUNT, REFUND_HASH, "cancel"),
      ).rejects.toMatchObject({ code: "invariant" })
      const { operationId: refundId } = await refundRow()
      await saveRefundSubmitted(session(), refundId, SECRET, "direct", ACCOUNT, REFUND_HASH, "cancel")
      expect((await store.get(refundId))?.txHash).toBe(REFUND_HASH)
    })
  })
})
