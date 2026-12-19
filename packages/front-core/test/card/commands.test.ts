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

it("retains exact withdrawal bytes and hash across restart, and ignores generic operation completion", async () => {
  const backend = memoryBackend()
  const commands = createCardCommands(openDatabase(backend))
  const withdrawal: CardCommand = {
    ...command,
    method: "POST",
    path: "/card/vaults/fixture/withdrawals",
    withdrawal: {
      vaultId: "fixture",
      intent: "ZXhhY3Qtd2lyZS1ieXRlcw==",
      stage: "waitingApproval",
    },
  }
  await commands.apply(command.id, { type: "prepare", command: withdrawal })
  await commands.apply(command.id, { type: "accepted", operation: "op" })
  await commands.apply(command.id, { type: "resolved", operation: "op", state: "completed" })
  expect(commands.view.get().records[0]?.state).toBe("pending")
  expect(
    await commands.apply(command.id, { type: "withdrawalStart", operation: "op" }),
  ).toBeDefined()
  expect(
    await commands.apply(command.id, { type: "withdrawalStart", operation: "op" }),
  ).toBeUndefined()
  await commands.apply(command.id, { type: "withdrawalNotBroadcast" })
  expect(commands.view.get().records[0]?.withdrawal?.stage).toBe("waitingApproval")
  await commands.apply(command.id, { type: "withdrawalStart", operation: "op" })
  const txHash = `0x${"11".repeat(32)}`
  await commands.apply(command.id, { type: "withdrawalHash", txHash, expiresAtMs: 123000 })
  await commands.apply(command.id, { type: "withdrawalProgress", stage: "unknown" })
  await expect(
    commands.apply(command.id, { type: "withdrawalNotBroadcast" }),
  ).rejects.toMatchObject({ code: "card.intentConflict" })
  const restored = createCardCommands(openDatabase(backend))
  const [record] = await loadRecords(restored.view)
  expect(record).toMatchObject({
    state: "pending",
    intent: command.intent,
    withdrawal: { intent: withdrawal.withdrawal!.intent, stage: "unknown", txHash },
  })
  await expect(
    restored.apply(command.id, {
      type: "withdrawalHash",
      txHash: `0x${"22".repeat(32)}`,
      expiresAtMs: 123000,
    }),
  ).rejects.toMatchObject({ code: "card.intentConflict" })
  await restored.apply(command.id, {
    type: "withdrawalFinalized",
    txHash,
    finality: { blockHash: "hash", height: "1", blockTime: "100", evidence: "evidence" },
  })
  expect(restored.view.get().records[0]).toMatchObject({
    state: "completed",
    withdrawal: { stage: "delivered" },
  })
})

it("atomically reserves one active withdrawal command per Vault with its exact envelope", async () => {
  const commands = createCardCommands(openDatabase(memoryBackend()))
  const create = (id: string): CardCommand => ({
    ...command,
    id,
    intent: { ...command.intent, requestRef: id },
    withdrawal: { vaultId: "same-vault", intent: "ZXhhY3Q=", stage: "waitingApproval" },
  })
  const results = await Promise.allSettled(
    ["first", "second"].map((id) => commands.apply(id, { type: "prepare", command: create(id) })),
  )
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1)
  const [active] = await loadRecords(commands.view)
  await commands.apply(active!.id, { type: "unknown" })
  await expect(
    commands.apply("third", { type: "prepare", command: create("third") }),
  ).rejects.toMatchObject({ code: "card.intentConflict" })
  await commands.apply(active!.id, { type: "notAccepted" })
  await commands.apply("third", { type: "prepare", command: create("third") })
  expect(await loadRecords(commands.view)).toHaveLength(2)
})

it("atomically retains a reverted attempt before clearing its hash for another attempt", async () => {
  const backend = memoryBackend()
  const commands = createCardCommands(openDatabase(backend))
  const firstHash = `0x${"11".repeat(32)}`
  const secondHash = `0x${"22".repeat(32)}`
  const finality = {
    blockHash: "exact-block",
    height: "10",
    blockTime: "100",
    evidence: "canonical-evidence",
  }
  const withdrawal: CardCommand = {
    ...command,
    withdrawal: { vaultId: "vault", intent: "ZXhhY3Q=", stage: "waitingApproval" },
  }
  await commands.apply(command.id, { type: "prepare", command: withdrawal })
  await commands.apply(command.id, { type: "accepted", operation: "op" })
  await commands.apply(command.id, { type: "withdrawalStart", operation: "op" })
  await commands.apply(command.id, {
    type: "withdrawalHash",
    txHash: firstHash,
    expiresAtMs: 200000,
  })
  await expect(
    commands.apply(command.id, { type: "withdrawalRetry", txHash: firstHash }),
  ).rejects.toMatchObject({ code: "card.intentConflict" })
  await commands.apply(command.id, { type: "withdrawalReverted", txHash: firstHash, finality })
  backend.failing.commits = true
  await expect(
    commands.apply(command.id, { type: "withdrawalRetry", txHash: firstHash }),
  ).rejects.toThrow()
  backend.failing.commits = false
  const restored = createCardCommands(openDatabase(backend))
  expect((await loadRecords(restored.view))[0]?.withdrawal).toMatchObject({
    txHash: firstHash,
    attempts: [{ txHash: firstHash, outcome: "reverted", finality }],
  })
  await restored.apply(command.id, { type: "withdrawalRetry", txHash: firstHash })
  await restored.apply(command.id, { type: "withdrawalStart", operation: "op" })
  await expect(
    restored.apply(command.id, { type: "withdrawalHash", txHash: firstHash, expiresAtMs: 200000 }),
  ).rejects.toMatchObject({ code: "card.intentConflict" })
  await restored.apply(command.id, {
    type: "withdrawalHash",
    txHash: secondHash,
    expiresAtMs: 200000,
  })
  const [record] = await loadRecords(createCardCommands(openDatabase(backend)).view)
  expect(record).toMatchObject({
    id: command.id,
    intent: command.intent,
    operation: "op",
    withdrawal: { txHash: secondHash, attempts: [{ txHash: firstHash, finality }] },
  })
})
