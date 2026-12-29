import type { Requests } from "../../src/engine/messaging/requests"
import { incomingRequestToRow } from "../../src/xmtp/incomingRequestRow"
import type { RequestStoreWrites } from "../../src/xmtp/requestReceiverTypes"

/** The receiver's writes over a requests store, every row dated 1. */
export const storeWrites = (requests: Requests): RequestStoreWrites => ({
  addIncomingRequest: (input) => requests.addIncoming(incomingRequestToRow(input, 1)),
  decline: (id) => requests.decline(id),
  claimPaidAnotherWay: (id, method, at) => requests.claimPaidAnotherWay(id, method, at ?? 1),
  setDepositAddress: (id, address) => requests.setDepositAddress(id, address),
})
