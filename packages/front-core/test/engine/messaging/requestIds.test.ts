import { describe, expect, it } from "vitest"
import {
  AztecPaymentRequestCodec,
  buildTransferMetaForSend,
  decodeTransferMeta,
  type AztecPaymentRequestContent,
} from "@obsidion/sdk"
import {
  createRequests,
  payersToApprove,
  receivesForRequest,
  resolveRequests,
  type RequestPayments,
  type StoredRequest,
} from "../../../src/engine/messaging/requests"
import { operationRow, type TransferOperation } from "../../../src/engine/operations/operations"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"
import type { ScannedTransferEvent } from "../../../src/core/services/transactions/TransferEventScanner"
import { RequestReceiver } from "../../../src/xmtp/RequestReceiver"
import { incomingRequestToRow } from "../../../src/xmtp/incomingRequestRow"
import type { Transaction } from "../../../src/types/transactions"
import {
  ALICE,
  event,
  harness,
  ME,
  TOKEN,
} from "../../services/transactions/transferScannerHarness"

const CANONICAL = `0x0${"f".repeat(63)}`
const CASE_ONLY = `0x0${"F".repeat(63)}`
const SHORT = "0x1"
const DIGITS_63 = `0x${"f".repeat(63)}`
const TX = `0x${"0e".repeat(32)}`
const AMOUNT = "1000000"

const packet = (requestId: string): AztecPaymentRequestContent => ({
  kind: "request",
  requestId,
  requesterTag: "alice",
  amountAtomic: AMOUNT,
  token: TOKEN.address,
  decimals: TOKEN.decimals,
  networkId: "net",
})

/** The packet as the payer's codec reads it off the wire. */
function decoded(requestId: string): AztecPaymentRequestContent {
  const codec = new AztecPaymentRequestCodec()
  const bytes = new TextEncoder().encode(JSON.stringify(packet(requestId)))
  return codec.decode({ type: codec.contentType, parameters: {}, content: bytes })
}

/** One installation of the payer's wallet that received `content`, and its request's status. */
async function installation(content: AztecPaymentRequestContent) {
  const payments = memoryStore<RequestPayments & { loaded: boolean; failed: boolean }>({
    rows: [],
    deposits: [],
    loaded: true,
    failed: false,
  })
  const requests = createRequests({
    db: openDatabase(memoryBackend()),
    payments: payments.readonly,
  })
  await requests.ready
  const receiver = new RequestReceiver({
    addIncomingRequest: (input) => requests.addIfAbsent(incomingRequestToRow(input, 1)),
    decline: (id) => requests.decline(id),
    claimPaidAnotherWay: (id, method, at) => requests.claimPaidAnotherWay(id, method, at ?? 1),
    setDepositAddress: (id, address) => requests.setDepositAddress(id, address),
  })
  expect(await receiver.process({ content })).toEqual({ status: "accepted", kind: "request" })
  return async (rows: readonly Transaction[]) => {
    payments.set({ rows, deposits: [], loaded: true, failed: false })
    return (await requests.all())[0]?.status
  }
}

/** The paying installation's own send: its operation, filed with the stored request's id. */
const sent = (requestId: string): Transaction =>
  operationRow({
    operationId: "op",
    flow: "send",
    summary: "$1 to @alice",
    state: "settled",
    startedAt: 1,
    endedAt: 2,
    txHash: TX,
    kind: "send",
    payload: {
      networkId: "net",
      token: { ...TOKEN, name: "DAI", logo: "", amount: 1, price: 1 },
      amountAtomic: AMOUNT,
      to: ALICE,
      toTag: "alice",
      requestId,
    },
  } as TransferOperation)

/** The id a send built for `requestId` carries in its `Transfer.meta`, as the scan reads it. */
const carried = (requestId: string) =>
  decodeTransferMeta(buildTransferMetaForSend({ requestId })).requestId

/** The rows the history scan rebuilds from `scanned`. */
async function scan(scanned: ScannedTransferEvent): Promise<readonly Transaction[]> {
  const h = harness({ events: [scanned], head: 20 })
  await h.pass()
  await h.transfers.ready
  return h.transfers.view.get().records as readonly Transaction[]
}

/** The payer's send of `requestId` as an installation that rebuilt its sends reads it. */
const rebuiltSend = (requestId: string) =>
  scan({
    txHash: TX,
    from: ME,
    to: ALICE,
    amount: AMOUNT,
    blockNumber: 10,
    requestId: carried(requestId),
  })

describe("a request id and the send that paid it", () => {
  it.each([
    ["canonical", CANONICAL],
    ["case-only", CASE_ONLY],
  ])("a %s id the codec takes reads paid where it was paid and after a rebuild", async (_, id) => {
    const paying = await installation(decoded(id))
    const rebuilding = await installation(decoded(id))
    expect(await paying([sent(id)])).toBe("fulfilled")
    expect(await rebuilding(await rebuiltSend(id))).toBe("fulfilled")
  })

  it.each([
    ["short", SHORT],
    ["63-digit", DIGITS_63],
  ])("an older build's request under a %s id reads paid after a rebuild", async (_, id) => {
    const paying = await installation(packet(id))
    const rebuilding = await installation(packet(id))
    expect(await paying([sent(id)])).toBe("fulfilled")
    expect(await rebuilding(await rebuiltSend(id))).toBe("fulfilled")
  })

  it.each([
    ["zero", "0x0"],
    ["padded zero", `0x${"0".repeat(64)}`],
  ])("an older build's request under a %s id reads paid only where it was paid", async (_, id) => {
    const paying = await installation(packet(id))
    const rebuilding = await installation(packet(id))
    expect(carried(id)).toBeUndefined()
    expect(await paying([sent(id)])).toBe("fulfilled")
    expect(await rebuilding(await rebuiltSend(id))).toBe("pending")
  })

  it.each([
    ["short", SHORT],
    ["63-digit", DIGITS_63],
    ["case-only", CASE_ONLY],
  ])("an outgoing request under a %s id is paid by its receive, from its payer", async (_, id) => {
    const request: StoredRequest = {
      id,
      contactTag: "alice",
      amount: 1,
      asset: "DAI",
      direction: "outgoing",
      status: "pending",
      createdAt: 0,
      kind: "contact",
      amountAtomic: AMOUNT,
      tokenDecimals: TOKEN.decimals,
      tokenAddress: TOKEN.address,
    }
    const rows = await scan(event({ txHash: TX, amount: AMOUNT, requestId: carried(id) }))
    const read = resolveRequests([request], { rows, deposits: [] })
    expect(read[0]).toMatchObject({ status: "fulfilled", fulfillmentTxHash: TX })
    expect(receivesForRequest(rows, id)).toEqual(rows)
    expect(payersToApprove(read, rows)).toEqual([{ requestId: id, payer: ALICE }])
  })
})
