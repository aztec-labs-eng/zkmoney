import { afterAll, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress, AztecAddress } from "@aztec-labs/aztec.js/addresses"
import {
  deriveCardAuth,
  cardFastWithdrawalBytes,
  cardRollupId,
  verifyCardHeaderFinality,
  type CardFinalityConfig,
  type CardFastWithdrawal,
} from "@obsidion/sdk/card"
import {
  cardBase64,
  cardDigest,
  cardIntentBytes,
  createCardCommands,
  createCardGateway,
  fixed,
  loadRecords,
  memoryBackend,
  openDatabase,
  type CardSession,
} from "@obsidion/front-core/headless"
import { createCardFinalityTestFixture } from "@obsidion/sdk/test"
import {
  openCardWithdrawalFlow,
  type CardWithdrawalFlowDeps,
} from "../../src/flows/card/cardWithdrawalFlow"
const controller = AztecAddress.fromNumberUnsafe(1)
const vaultId = "11111111-1111-4111-8111-111111111111"
const operation = "22222222-2222-4222-8222-222222222222"
const hash = `0x${"11".repeat(32)}`
const session: CardSession = {
  token: "test-only",
  expiresIn: 900,
  holderId: "holder",
  authVersion: "1",
  generationId: "generation",
  generation: "1",
  profile: "initial_v1",
}
const signer = deriveCardAuth(new Fr(42), { profile: "initial_v1" })
afterAll(() => signer.destroy())
function fixture() {
  const backend = memoryBackend()
  const commands = createCardCommands(openDatabase(backend))
  const withdrawal: CardFastWithdrawal = {
    domain: {
      version: 1,
      chainId: new Fr(1),
      rollupId: cardRollupId(1n, EthAddress.fromString(`0x${"01".repeat(20)}`), new Fr(1)),
      programIdHash: new Uint8Array(32).fill(3),
      token: AztecAddress.fromNumberUnsafe(4),
      settlementBuffer: AztecAddress.fromNumberUnsafe(5),
    },
    vault: AztecAddress.fromNumberUnsafe(6),
    cardholder: controller,
    controllerEpoch: 7n,
    actionNonce: 8n,
    amount: 10n,
    recipient: controller,
    expiresAt: 280n,
  }
  let approvalIntent = cardBase64(cardFastWithdrawalBytes(withdrawal))
  let approvalSignature = new Uint8Array(64)
  let approvalAvailable = true
  let withheldStatus = "complete"
  const fetcher = vi.fn<typeof fetch>(async (_url, options) =>
    options?.method === "POST"
      ? Response.json({ operation, status: "pending" })
      : Response.json({
          id: operation,
          status: approvalAvailable ? "signed" : withheldStatus,
          ...(approvalAvailable
            ? {
                withdrawal: {
                  encodingVersion: 1,
                  intent: approvalIntent,
                  cosignature: cardBase64(approvalSignature),
                  keyRevision: cardBase64(new Uint8Array([9, 8, 7])),
                },
              }
            : {}),
        }),
  )
  const gateway = createCardGateway(
    {
      url: "https://card.example",
      audience: "wallet",
      chain: "31337",
      program: "program",
      signingPublicKey: new Uint8Array(32).fill(1),
    },
    fetcher,
    () => 100000,
  )
  const execution = {
    createIntent: vi.fn(async () => withdrawal),
    verifyApproval: vi.fn(() => ({
      keyId: 7,
      revision: new Uint8Array([9, 8, 7]),
      publicKeyX: new Uint8Array(32),
      publicKeyY: new Uint8Array(32),
    })),
    submit: vi.fn(
      async (input: {
        onTxHash: (hash: string, metadata: { expiresAtMs: number }) => Promise<void>
      }) => {
        await input.onTxHash(hash, { expiresAtMs: 300000 })
        return hash as never
      },
    ),
  }
  const observe = vi.fn(async () => ({
    txHash: { equals: () => true },
    isMined: () => false,
  }))
  const nodeInfo = vi.fn(async () => ({
    l1ChainId: 1,
    rollupVersion: 1,
    realProofs: true,
    l1ContractAddresses: { rollupAddress: EthAddress.fromString(`0x${"01".repeat(20)}`) },
  }))
  const tip = vi.fn(async () => ({ header: { globalVariables: { timestamp: 100n } } }))
  const deps = {
    gateway,
    session: fixed("test.card", session),
    signer,
    commands,
    now: () => 100000,
    requestRef: vi.fn(() => "request-1"),
    refresh: vi.fn(),
    vaultId,
    controller,
    readFinalizedControl: vi.fn<CardWithdrawalFlowDeps["readFinalizedControl"]>(async () => null),
    execution,
    finality: {
      node: { getNodeInfo: nodeInfo, getTxReceipt: observe, getBlockData: tip },
      l1: { getChainId: async () => 1 },
      l1ChainId: 1,
      rollupAddress: `0x${"01".repeat(20)}`,
      protocolVersion: new Fr(1),
      domain: withdrawal.domain,
    } as unknown as CardFinalityConfig,
  }
  return {
    backend,
    commands,
    withdrawal,
    fetcher,
    deps,
    execution,
    observe,
    nodeInfo,
    tip,
    renewApproval() {
      approvalSignature = new Uint8Array(64).fill(2)
    },
    alterApproval() {
      approvalIntent = cardBase64(cardFastWithdrawalBytes({ ...withdrawal, amount: 11n }))
    },
    completeOperation(status = "complete") {
      approvalAvailable = false
      withheldStatus = status
    },
  }
}
it("sends no HTTP when durable command creation fails", async () => {
  const f = fixture()
  await f.commands.ready
  f.backend.failing.commits = true
  const flow = openCardWithdrawalFlow(f.deps)
  await flow.request(10n)
  expect(f.fetcher).not.toHaveBeenCalled()
  expect(f.execution.submit).not.toHaveBeenCalled()
  expect(flow.state.get()).toMatchObject({
    phase: "refused",
    failure: { code: "card.storageUnavailable" },
  })
})
it("restores the exact envelope after an ambiguous HTTP request and blocks a second identity", async () => {
  const f = fixture()
  f.fetcher.mockRejectedValueOnce(new Error("lost response"))
  await openCardWithdrawalFlow(f.deps).request(10n)
  const [original] = await loadRecords(f.commands.view)
  const restored = createCardCommands(openDatabase(f.backend))
  const flow = openCardWithdrawalFlow({ ...f.deps, commands: restored })
  await flow.resume()
  await flow.request(99n)
  expect(flow.state.get()).toMatchObject({ phase: "unknown", requestRef: "request-1" })
  expect((await loadRecords(restored.view))[0]?.intent).toEqual(original?.intent)
  expect(f.fetcher).toHaveBeenCalledTimes(1)
  expect(f.execution.createIntent).toHaveBeenCalledTimes(1)
})
it("rejects a substituted approval before the chain-attempt marker or SDK submission", async () => {
  const f = fixture()
  const flow = openCardWithdrawalFlow(f.deps)
  await flow.request(10n)
  f.alterApproval()
  await flow.execute({})
  expect(f.execution.submit).not.toHaveBeenCalled()
  expect(f.execution.verifyApproval).not.toHaveBeenCalled()
  expect(flow.state.get().failure?.code).toBe("card.intentConflict")
  expect((await loadRecords(f.commands.view))[0]?.withdrawal?.stage).toBe("waitingApproval")
})
it("does not treat a completed gateway operation as delivered tokens", async () => {
  const f = fixture()
  const flow = openCardWithdrawalFlow(f.deps)
  await flow.request(10n)
  f.completeOperation()
  await flow.check()
  expect(flow.state.get()).toMatchObject({ phase: "waitingApproval", operationStatus: "complete" })
  expect((await loadRecords(f.commands.view))[0]?.state).toBe("pending")
  expect(f.observe).not.toHaveBeenCalled()
})
it("persists the hash before a lost broadcast response and resumes observation without resending", async () => {
  const f = fixture()
  f.execution.submit.mockImplementationOnce(async (input) => {
    await input.onTxHash(hash, { expiresAtMs: 300000 })
    throw new Error("broadcast response lost")
  })
  const flow = openCardWithdrawalFlow(f.deps)
  await flow.request(10n)
  await flow.execute({})
  expect(flow.state.get()).toMatchObject({ phase: "unknown", txHash: hash })
  const restored = createCardCommands(openDatabase(f.backend))
  const resumed = openCardWithdrawalFlow({ ...f.deps, commands: restored })
  await resumed.resume()
  await resumed.execute({})
  await resumed.check()
  expect(resumed.state.get()).toMatchObject({ phase: "unknown", txHash: hash })
  await resumed.check()
  expect(resumed.state.get()).toMatchObject({ phase: "unknown", txHash: hash })
  expect(f.execution.submit).toHaveBeenCalledTimes(1)
  expect(f.fetcher).toHaveBeenCalledTimes(2)
})
it("prevents the broadcast when durable hash persistence fails and never retries after restart", async () => {
  const f = fixture()
  const broadcast = vi.fn()
  f.execution.submit.mockImplementationOnce(async (input) => {
    f.backend.failing.commits = true
    await input.onTxHash(hash, { expiresAtMs: 300000 })
    broadcast()
    return hash as never
  })
  const flow = openCardWithdrawalFlow(f.deps)
  await flow.request(10n)
  await flow.execute({})
  expect(broadcast).not.toHaveBeenCalled()
  expect(flow.state.get().failure?.code).toBe("card.storageUnavailable")
  f.backend.failing.commits = false
  const restored = createCardCommands(openDatabase(f.backend))
  const resumed = openCardWithdrawalFlow({ ...f.deps, commands: restored })
  await resumed.resume()
  await resumed.execute({})
  expect(resumed.state.get().phase).toBe("unknown")
  expect(f.execution.submit).toHaveBeenCalledTimes(1)
})
it("blocks a second flow from starting an already persisted chain attempt", async () => {
  const f = fixture()
  const first = openCardWithdrawalFlow(f.deps)
  await first.request(10n)
  const second = openCardWithdrawalFlow(f.deps)
  await second.resume()
  await Promise.all([first.execute({}), second.execute({})])
  expect(f.execution.submit).toHaveBeenCalledTimes(1)
})

it("recovers the original gateway identity through the exact receipt resolver", async () => {
  const f = fixture()
  const normal = f.fetcher.getMockImplementation()!
  f.fetcher.mockRejectedValueOnce(new Error("lost response"))
  await openCardWithdrawalFlow(f.deps).request(10n)
  const [command] = await loadRecords(f.commands.view)
  f.fetcher.mockImplementation(async (url, options) => {
    if (String(url).endsWith("/card/operations/resolve")) {
      expect(JSON.parse(String(options?.body))).toEqual({
        method: command!.method,
        path: command!.path,
        authVersion: "1",
        intent: command!.intent,
      })
      return Response.json({
        kind: "operation",
        operation,
        status: "signed",
        intentDigest: cardDigest(
          cardIntentBytes(command!.method, command!.path, session.holderId, "1", command!.intent),
        ),
      })
    }
    return normal(url, options)
  })
  const resumed = openCardWithdrawalFlow({
    ...f.deps,
    commands: createCardCommands(openDatabase(f.backend)),
  })
  await resumed.resume()
  await resumed.check()
  expect(resumed.state.get()).toMatchObject({ phase: "ready", operation, requestRef: command!.id })
  expect(f.deps.requestRef).toHaveBeenCalledTimes(1)
  expect(f.execution.submit).not.toHaveBeenCalled()
})
it("retains unknown after a generic receipt404 and blocks a replacement request", async () => {
  const f = fixture()
  f.fetcher.mockRejectedValueOnce(new Error("lost response"))
  const flow = openCardWithdrawalFlow(f.deps)
  await flow.request(10n)
  f.fetcher.mockResolvedValueOnce(Response.json({ error: "not_found" }, { status: 404 }))
  await flow.check()
  await flow.request(12n)
  expect(flow.state.get().phase).toBe("unknown")
  expect(f.deps.requestRef).toHaveBeenCalledTimes(1)
  expect((await loadRecords(f.commands.view))[0]?.state).toBe("unknown")
})
it("rejects failed approval verification before creating a chain attempt", async () => {
  const f = fixture()
  const flow = openCardWithdrawalFlow(f.deps)
  await flow.request(10n)
  f.execution.verifyApproval.mockImplementationOnce(() => {
    throw new Error("invalid approval signature")
  })
  await flow.execute({})
  expect(f.execution.submit).not.toHaveBeenCalled()
  expect((await loadRecords(f.commands.view))[0]?.withdrawal?.stage).toBe("waitingApproval")
})

it("keeps malformed operation receipts unknown so the exact resolver can recover", async () => {
  const f = fixture()
  f.fetcher.mockResolvedValueOnce(Response.json({ operation: "invalid-id", status: "pending" }))
  const flow = openCardWithdrawalFlow(f.deps)
  await flow.request(10n)
  expect(flow.state.get().phase).toBe("unknown")
  expect((await loadRecords(f.commands.view))[0].operation).toBeUndefined()
  expect((await loadRecords(f.commands.view))[0]).toMatchObject({
    state: "unknown",
  })
  expect(f.execution.submit).not.toHaveBeenCalled()
})

it("never releases the active request when the node disables proof verification", async () => {
  const f = fixture()
  const flow = openCardWithdrawalFlow(f.deps)
  await flow.request(10n)
  await flow.execute({})
  f.nodeInfo.mockResolvedValueOnce({ ...(await f.nodeInfo()), realProofs: false })
  await flow.check()
  expect(flow.state.get().phase).toBe("unknown")
  expect((await loadRecords(f.commands.view))[0]?.state).toBe("pending")
  await flow.request(12n)
  expect(f.execution.createIntent).toHaveBeenCalledTimes(1)
})
it("rejects a finality deployment mismatch before saving or sending a signed request", async () => {
  const f = fixture()
  f.deps.finality.protocolVersion = new Fr(7)
  const flow = openCardWithdrawalFlow(f.deps)
  await flow.request(10n)
  expect(f.fetcher).not.toHaveBeenCalled()
  expect(await loadRecords(f.commands.view)).toEqual([])
})

it("retries the same approved intent after a live rejection before onTxHash", async () => {
  const f = fixture()
  f.execution.submit.mockRejectedValueOnce(new Error("fee preparation failed"))
  const flow = openCardWithdrawalFlow(f.deps)
  await flow.request(10n)
  const [prepared] = await loadRecords(f.commands.view)
  await flow.execute({})
  expect(flow.state.get().phase).toBe("waitingApproval")
  expect((await loadRecords(f.commands.view))[0]?.withdrawal?.stage).toBe("waitingApproval")
  await flow.execute({})
  expect(flow.state.get()).toMatchObject({ phase: "submitted", txHash: hash })
  expect(f.execution.submit).toHaveBeenCalledTimes(2)
  expect((await loadRecords(f.commands.view))[0]?.intent).toEqual(prepared!.intent)
  expect(f.deps.requestRef).toHaveBeenCalledTimes(1)
})
it("keeps a crash after the attempt marker unknown instead of inferring a live rejection", async () => {
  const f = fixture()
  await openCardWithdrawalFlow(f.deps).request(10n)
  await f.commands.apply("request-1", { type: "withdrawalStart", operation })
  const flow = openCardWithdrawalFlow({
    ...f.deps,
    commands: createCardCommands(openDatabase(f.backend)),
  })
  await flow.resume()
  await flow.execute({})
  await flow.check()
  expect(flow.state.get().phase).toBe("unknown")
  expect(f.execution.submit).not.toHaveBeenCalled()
})
it("does not unlock an accepted request from a status-only cancelled result", async () => {
  const f = fixture()
  const flow = openCardWithdrawalFlow(f.deps)
  await flow.request(10n)
  f.completeOperation("cancelled")
  await flow.check()
  await flow.request(12n)
  expect(flow.state.get().phase).toBe("waitingApproval")
  expect((await loadRecords(f.commands.view))[0]?.state).toBe("pending")
  expect(f.deps.requestRef).toHaveBeenCalledTimes(1)
})
it("preserves submitted progress when a canonical finality poll is inconclusive", async () => {
  const f = fixture()
  const flow = openCardWithdrawalFlow(f.deps)
  await flow.request(10n)
  await flow.execute({})
  await flow.check()
  expect(flow.state.get()).toMatchObject({ phase: "submitted", txHash: hash })
  expect((await loadRecords(f.commands.view))[0]?.withdrawal?.stage).toBe("submitted")
})
it("delivers through the concrete verifier and then allows a new request using synthetic RPC evidence", async () => {
  const f = fixture()
  f.deps.finality = await createCardFinalityTestFixture(f.deps.finality, hash)
  const flow = openCardWithdrawalFlow(f.deps)
  await flow.request(10n)
  await flow.execute({})
  await flow.check()
  expect(flow.state.get()).toMatchObject({ phase: "delivered", txHash: hash })
  expect((await loadRecords(f.commands.view))[0]).toMatchObject({
    state: "completed",
    withdrawal: { stage: "delivered" },
  })
  f.deps.requestRef.mockReturnValueOnce("request-2")
  await flow.request(10n)
  expect(flow.state.get()).toMatchObject({ phase: "waitingApproval", requestRef: "request-2" })
  expect(await loadRecords(f.commands.view)).toHaveLength(2)
})

async function finalizedControl(f: ReturnType<typeof fixture>, blockTime = 100n, nonce = 8n) {
  const finality = await createCardFinalityTestFixture(f.deps.finality, hash, "success", blockTime)
  const block = await finality.node.getBlockData(1 as never)
  const evidence = await verifyCardHeaderFinality(finality, block!.header)
  return {
    ...evidence!,
    vault: f.withdrawal.vault,
    control: { cardholder: controller, epoch: 7n, nonce },
  }
}

it("retains a reverted attempt across restart and waits while the service withholds approval", async () => {
  const f = fixture()
  const flow = openCardWithdrawalFlow(f.deps)
  await flow.request(10n)
  await flow.execute({})
  f.deps.finality = await createCardFinalityTestFixture(f.deps.finality, hash, "reverted")
  f.deps.readFinalizedControl.mockResolvedValue(await finalizedControl(f))
  f.completeOperation("included")
  const restored = openCardWithdrawalFlow({
    ...f.deps,
    commands: createCardCommands(openDatabase(f.backend)),
  })
  await restored.resume()
  await restored.check()
  // Reload from the database because the restored Store owns this write.
  const [durable] = await loadRecords(createCardCommands(openDatabase(f.backend)).view)
  expect(durable).toMatchObject({
    id: "request-1",
    operation,
    state: "pending",
    withdrawal: {
      intent: cardBase64(cardFastWithdrawalBytes(f.withdrawal)),
      stage: "waitingApproval",
      attempts: [{ txHash: hash, outcome: "reverted", finality: { height: "1" } }],
    },
  })
  expect(durable?.withdrawal?.txHash).toBeUndefined()
  await restored.check()
  await restored.execute({})
  expect(f.execution.submit).toHaveBeenCalledTimes(1)
  expect(restored.state.get().phase).toBe("waitingApproval")
})

it("retains a reverted attempt when finalized authority advanced", async () => {
  const f = fixture()
  const flow = openCardWithdrawalFlow(f.deps)
  await flow.request(10n)
  await flow.execute({})
  f.deps.finality = await createCardFinalityTestFixture(f.deps.finality, hash, "reverted")
  f.deps.readFinalizedControl.mockResolvedValue(await finalizedControl(f, 100n, 9n))
  await flow.check()
  expect((await loadRecords(f.commands.view))[0]?.withdrawal).toMatchObject({
    txHash: hash,
    stage: "unknown",
    attempts: [{ txHash: hash, outcome: "reverted" }],
  })
})

it.each([
  { time: 280n, nonce: 8n },
  { time: 281n, nonce: 9n },
])(
  "does not release a crashed attempt at expiry equality or with advanced nonce: %s",
  async ({ time, nonce }) => {
    const f = fixture()
    const flow = openCardWithdrawalFlow(f.deps)
    await flow.request(10n)
    await f.commands.apply("request-1", { type: "withdrawalStart", operation })
    f.deps.readFinalizedControl.mockResolvedValue(await finalizedControl(f, time, nonce))
    f.tip.mockResolvedValue({ header: { globalVariables: { timestamp: 281n } } })
    const restored = openCardWithdrawalFlow(f.deps)
    await restored.resume()
    await restored.check()
    expect((await loadRecords(f.commands.view))[0]?.state).toBe("pending")
    expect(restored.state.get().phase).toBe("unknown")
  },
)

it("closes a crashed no-hash attempt only after finalized strict expiry and unchanged authority", async () => {
  const f = fixture()
  const flow = openCardWithdrawalFlow(f.deps)
  await flow.request(10n)
  await f.commands.apply("request-1", { type: "withdrawalStart", operation })
  f.deps.readFinalizedControl.mockResolvedValue(await finalizedControl(f, 281n))
  f.tip.mockResolvedValue({ header: { globalVariables: { timestamp: 281n } } })
  const restored = openCardWithdrawalFlow(f.deps)
  await restored.resume()
  await restored.check()
  const [command] = await loadRecords(f.commands.view)
  expect(command).toMatchObject({
    state: "refused",
    withdrawal: {
      stage: "expired",
      nonexecution: { blockTime: "281", height: "1" },
    },
  })
  expect(restored.state.get().phase).toBe("expired")
  expect(f.execution.submit).not.toHaveBeenCalled()
  const next = { ...command!, id: "next", intent: { ...command!.intent, requestRef: "next" } }
  await expect(f.commands.apply("next", { type: "prepare", command: next })).resolves.toBeDefined()
})

it("submits a distinct attempt with current approval while retaining exact W and operation identity", async () => {
  const f = fixture()
  const flow = openCardWithdrawalFlow(f.deps)
  await flow.request(10n)
  await flow.execute({})
  const [original] = await loadRecords(f.commands.view)
  f.deps.finality = await createCardFinalityTestFixture(f.deps.finality, hash, "reverted")
  f.deps.readFinalizedControl.mockResolvedValue(await finalizedControl(f))
  await flow.check()
  f.renewApproval()
  const nextHash = `0x${"22".repeat(32)}`
  f.execution.submit.mockImplementationOnce(async (input) => {
    await input.onTxHash(nextHash, { expiresAtMs: 300000 })
    return nextHash as never
  })
  await flow.execute({})
  const [retried] = await loadRecords(createCardCommands(openDatabase(f.backend)).view)
  expect(retried).toMatchObject({
    id: original!.id,
    intent: original!.intent,
    operation: original!.operation,
    withdrawal: {
      intent: original!.withdrawal!.intent,
      stage: "submitted",
      txHash: nextHash,
      attempts: [{ txHash: hash, outcome: "reverted" }],
    },
  })
  expect(f.execution.submit).toHaveBeenCalledTimes(2)
  const [first, second] = f.execution.submit.mock.calls.map(
    ([value]) =>
      value as unknown as {
        intent: CardFastWithdrawal
        operationId: string
        signature: Uint8Array
      },
  )
  expect(cardFastWithdrawalBytes(first!.intent)).toEqual(cardFastWithdrawalBytes(second!.intent))
  expect(first!.operationId).toBe(second!.operationId)
  expect(second!.signature).toEqual(new Uint8Array(64).fill(2))
  expect(f.fetcher.mock.calls.filter(([, options]) => options?.method !== "POST")).toHaveLength(2)
})

it("does not open a cold recovery PXE while approval or transaction inclusion is pending before expiry", async () => {
  const f = fixture()
  const flow = openCardWithdrawalFlow(f.deps)
  await flow.request(10n)
  f.completeOperation("signing")
  await flow.check()
  await flow.check()
  expect(flow.state.get().phase).toBe("waitingApproval")
  expect(f.deps.readFinalizedControl).not.toHaveBeenCalled()
  const next = fixture()
  const sent = openCardWithdrawalFlow(next.deps)
  await sent.request(10n)
  await sent.execute({})
  await sent.check()
  await sent.check()
  expect(sent.state.get().phase).toBe("submitted")
  expect(next.deps.readFinalizedControl).not.toHaveBeenCalled()
})

it.each(["approval", "gateway_error"])(
  "runs canonical expiry recovery independently of %s",
  async (kind) => {
    const f = fixture()
    const flow = openCardWithdrawalFlow(f.deps)
    await flow.request(10n)
    f.tip.mockResolvedValue({ header: { globalVariables: { timestamp: 281n } } })
    f.deps.readFinalizedControl.mockResolvedValue(await finalizedControl(f, 281n))
    if (kind === "gateway_error") f.fetcher.mockRejectedValueOnce(new Error("gateway unavailable"))
    await flow.check()
    expect(flow.state.get().phase).toBe("expired")
    expect((await loadRecords(f.commands.view))[0]?.state).toBe("refused")
    expect(f.fetcher).toHaveBeenCalledTimes(1)
    expect(f.execution.submit).not.toHaveBeenCalled()
  },
)

it("uses a past-expiry tip only as a schedule hint when finalized proof is unavailable", async () => {
  const f = fixture()
  const flow = openCardWithdrawalFlow(f.deps)
  await flow.request(10n)
  f.tip.mockResolvedValue({ header: { globalVariables: { timestamp: 999999n } } })
  await flow.check()
  expect((await loadRecords(f.commands.view))[0]?.state).toBe("pending")
  expect(f.execution.submit).not.toHaveBeenCalled()
  expect(f.deps.readFinalizedControl).toHaveBeenCalledOnce()
})
