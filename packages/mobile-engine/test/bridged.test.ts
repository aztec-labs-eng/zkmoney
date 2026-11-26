import { memoryStore, type OperationRecord, type RecordSet } from "@obsidion/front-core/headless"
import { expect, it } from "vitest"
import { bridgedSession } from "../src/app/bridged"

it("bridges the Session's user Operations without their flows' payloads", () => {
  const record = (over: Partial<OperationRecord>) =>
    ({ operationId: "a", flow: "send", state: "sent", startedAt: 1, ...over } as OperationRecord)
  const view = memoryStore<RecordSet<OperationRecord>>({
    records: [
      record({ txHash: "0x1", summary: "$1 to @ana", payload: { secret: 1 } } as never),
      record({ operationId: "b", flow: "refuel", background: true }),
    ],
    loaded: true,
    failed: false,
  })
  const session = { operations: { view: view.readonly } } as never
  const { stores } = bridgedSession(session, {
    prepare: async () => {},
    tag: "ada",
    networkId: "1",
  })
  expect(stores.operations.get()).toEqual({
    records: [{ operationId: "a", flow: "send", state: "sent", startedAt: 1, txHash: "0x1" }],
    loaded: true,
    failed: false,
  })
})
