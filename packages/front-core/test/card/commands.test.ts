import { describe, expect, it } from "vitest"
import { createCardCommands, type CardCommand } from "../../src/engine/card/commands"
import { loadRecords } from "../../src/engine/store/persistentStore"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
const command: CardCommand = {
  id: "request-1",
  method: "PUT",
  path: "/card/cards/card-1/lock",
  state: "prepared",
  intent: { requestRef: "request-1", payload: "e30=", signature: "signed", expires: "1000" },
}
describe("durable card commands", () => {
  it("recovers the original intent after a lost response and rejects incompatible retries", async () => {
    const backend = memoryBackend()
    const db = openDatabase(backend)
    const first = createCardCommands(db.scoped("account/"))
    await first.apply(command.id, { type: "prepare", command })
    await first.apply(command.id, { type: "unknown" })
    const restored = createCardCommands(openDatabase(backend).scoped("account/"))
    await loadRecords(restored.view)
    expect(restored.view.get().records[0]).toMatchObject({
      intent: command.intent,
      state: "unknown",
    })
    await expect(
      restored.apply(command.id, {
        type: "prepare",
        command: { ...command, intent: { ...command.intent, payload: "bmV3" } },
      }),
    ).rejects.toMatchObject({ code: "card.intentConflict" })
    await restored.apply(command.id, { type: "accepted", operation: "op-1" })
    await restored.apply(command.id, { type: "unknown" })
    await restored.apply(command.id, {
      type: "resolved",
      operation: "op-other",
      state: "completed",
    })
    expect(restored.view.get().records[0]?.state).toBe("pending")
    await restored.apply(command.id, { type: "resolved", operation: "op-1", state: "completed" })
    await restored.apply(command.id, { type: "accepted", operation: "op-1" })
    expect(restored.view.get().records[0]?.state).toBe("completed")
  })
})

it("records a refusal without an operation and never overrides an accepted operation", async () => {
  const commands = createCardCommands(openDatabase(memoryBackend()))
  await commands.apply(command.id, { type: "prepare", command })
  await commands.apply(command.id, { type: "notAccepted" })
  expect(commands.view.get().records[0]?.state).toBe("refused")
  const next = { ...command, id: "next", intent: { ...command.intent, requestRef: "next" } }
  await commands.apply("next", { type: "prepare", command: next })
  await commands.apply("next", { type: "accepted", operation: "op" })
  await commands.apply("next", { type: "notAccepted" })
  expect(commands.view.get().records.find((row) => row.id === "next")?.state).toBe("pending")
})
