import { describe, expect, it } from "vitest"
import { openDatabase } from "../../src/engine/database"
import { memoryBackend } from "../../src/engine/memoryBackend"
import {
  createPayDetails,
  payDetailsTransition,
  type PayDetailsRecord,
} from "../../src/engine/payDetails"
import type { PayMethod } from "../../src/core/payDetails/payDetailsCodec"

const venmo: PayMethod = { id: 1, kind: "venmo", handle: "@joe" }
const revolut: PayMethod = { id: 2, kind: "revolut", handle: "@joe" }

describe("payDetailsTransition", () => {
  const saved: PayDetailsRecord = { version: 3, lastId: 2, methods: [venmo], operationId: "op-3" }

  it("lets only a newer version replace the record", () => {
    expect(
      payDetailsTransition(saved, { type: "found", version: 3, lastId: 2, methods: [revolut] }),
    ).toBeUndefined()
    expect(
      payDetailsTransition(saved, { type: "found", version: 2, lastId: 2, methods: [revolut] }),
    ).toBeUndefined()
    expect(
      payDetailsTransition(saved, { type: "found", version: 4, lastId: 2, methods: [revolut] }),
    ).toEqual({
      version: 4,
      lastId: 2,
      methods: [revolut],
    })
  })

  it("keeps the publishing Operation with a saved version", () => {
    expect(
      payDetailsTransition(undefined, {
        type: "saved",
        version: 1,
        lastId: 1,
        methods: [venmo],
        operationId: "op-1",
      }),
    ).toEqual({ version: 1, lastId: 1, methods: [venmo], operationId: "op-1" })
  })
})

describe("createPayDetails", () => {
  it("keeps the newest version across a reopen and ignores an older read of the chain", async () => {
    const backend = memoryBackend()
    const first = createPayDetails({ db: openDatabase(backend) })
    await first.ready
    expect(
      await first.apply({
        type: "saved",
        version: 2,
        lastId: 2,
        methods: [venmo],
        operationId: "op-2",
      }),
    ).toBe(true)
    expect(await first.apply({ type: "found", version: 1, lastId: 2, methods: [revolut] })).toBe(
      false,
    )

    const reopened = createPayDetails({ db: openDatabase(backend) })
    await reopened.ready
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(reopened.view.get().records).toEqual([
      { version: 2, lastId: 2, methods: [venmo], operationId: "op-2" },
    ])
  })
})
