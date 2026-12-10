import { describe, expect, it } from "vitest"
import {
  AztecPaymentRequestCodec,
  buildTransferMetaForSend,
  CodecDecodeError,
  decodeTransferMeta,
  type AztecPaymentRequestContent,
} from "@obsidion/sdk"
import { createRequests, type RequestPayments } from "../../../src/engine/messaging/requests"
import { operationRow, type TransferOperation } from "../../../src/engine/operations/operations"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"
import { RequestReceiver } from "../../../src/xmtp/RequestReceiver"
import { incomingRequestToRow } from "../../../src/xmtp/incomingRequestRow"
import type { Transaction } from "../../../src/types/transactions"
import { ALICE, harness, ME, TOKEN } from "../../services/transactions/transferScannerHarness"

const CANONICAL = `0x0${"f".repeat(63)}`
const TX = `0x${"0e".repeat(32)}`
const AMOUNT = "1000000"

const codec = new AztecPaymentRequestCodec()

/** The packet as the payer's codec reads it off the wire, or undefined when it refuses it. */
function decode(packet: AztecPaymentRequestContent): AztecPaymentRequestContent | undefined {
  const bytes = new TextEncoder().encode(JSON.stringify(packet))
  try {
    return codec.decode({ type: codec.contentType, parameters: {}, content: bytes })
  } catch (error) {
    expect(error).toBeInstanceOf(CodecDecodeError)
    return undefined
  }
}

/** One installation of the payer's wallet: its requests store, read against the rows it holds. */
async function installation() {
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
  const status = async (rows: readonly Transaction[]) => {
    payments.set({ rows, deposits: [], loaded: true, failed: false })
    return (await requests.all())[0]?.status
  }
  return { receiver, status }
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

/** The same send as an installation that rebuilt its sends reads it: through its meta, by the scan. */
async function scanned(requestId: string): Promise<readonly Transaction[]> {
  const carried = decodeTransferMeta(buildTransferMetaForSend({ requestId })).requestId
  const h = harness({
    events: [
      { txHash: TX, from: ME, to: ALICE, amount: AMOUNT, blockNumber: 10, requestId: carried },
    ],
    head: 20,
  })
  await h.pass()
  await h.transfers.ready
  return h.transfers.view.get().records as readonly Transaction[]
}

describe("a request id from the wire to the send that paid it", () => {
  it.each([
    ["canonical", CANONICAL, true, "fulfilled"],
    ["case-only", `0x0${"F".repeat(63)}`, true, "fulfilled"],
    ["short", "0x1", false, "fulfilled"],
    ["63-digit", `0x${"f".repeat(63)}`, false, "fulfilled"],
    ["zero", "0x0", false, "pending"],
    ["padded zero", `0x${"0".repeat(64)}`, false, "pending"],
  ] as const)(
    "a %s id: the codec takes it only when the chain carries it back, and an older build's row reads paid as far as it does",
    async (_, requestId, taken, rebuilt) => {
      const packet: AztecPaymentRequestContent = {
        kind: "request",
        requestId,
        requesterTag: "alice",
        amountAtomic: AMOUNT,
        token: TOKEN.address,
        decimals: TOKEN.decimals,
        networkId: "net",
      }
      const decoded = decode(packet)
      expect(decoded).toEqual(taken ? packet : undefined)
      // A refused id reaches the store only as an older build's codec let it through.
      const content = decoded ?? packet
      const paying = await installation()
      const rebuilding = await installation()
      for (const { receiver } of [paying, rebuilding]) {
        expect(await receiver.process({ content })).toEqual({ status: "accepted", kind: "request" })
      }
      expect(await paying.status([sent(requestId)])).toBe("fulfilled")
      expect(await rebuilding.status(await scanned(requestId))).toBe(rebuilt)
    },
  )
})
