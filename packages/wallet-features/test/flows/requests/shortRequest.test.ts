// @vitest-environment node
/** A link record's next version and its publish commit together, or not at all. */
import { expect, it } from "vitest"
import {
  createOperations,
  memoryBackend,
  openDatabase,
  type Write,
} from "@obsidion/front-core/headless"
import { beginPublish } from "../../../src/flows/operations/sponsoredSend"

async function opened() {
  const db = openDatabase(memoryBackend())
  const operations = createOperations({ db, now: () => 0 })
  await operations.ready
  return { db, operations, page: { now: () => 5 } }
}

const input = { operationId: "split_0_2", flow: "split", summary: "Split" } as const

it("begins the publish handed off in the write that saves its version", async () => {
  const session = await opened()
  const staged: Write[] = []
  await beginPublish(session, input, async (w) => staged.push(w) > 0)
  expect(staged).toHaveLength(1)
  expect(session.operations.view.get().records).toMatchObject([
    { operationId: "split_0_2", state: "local", handedOffAt: 5 },
  ])
})

it("commits nothing when another save took the version first", async () => {
  const session = await opened()
  await expect(beginPublish(session, input, async () => false)).rejects.toThrow()
  expect(session.operations.view.get().records).toEqual([])
  expect(session.operations.live.get().size).toBe(0)
})
