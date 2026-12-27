import { afterAll, describe, expect, it, vi } from "vitest"
import { deriveCardAuth } from "@obsidion/sdk/card"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  cardDigest,
  cardIntentBytes,
  createCardCommands,
  createCardGateway,
  fixed,
  loadRecords,
  memoryBackend,
  openDatabase,
  WalletError,
  type CardCommand,
  type CardSession,
} from "@obsidion/front-core/headless"
import { openCardFlow } from "../../src/flows/card/cardFlow"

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
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ operation: "op-1", status: "pending" }),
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
    () => 100_000,
  )
  const requestRef = vi.fn(() => "request-1")
  const refresh = vi.fn()
  const deps = {
    gateway,
    session: fixed("test.card", session),
    signer,
    commands,
    now: () => 100_000,
    requestRef,
    refresh,
  }
  return { backend, commands, fetcher, gateway, deps, refresh }
}
const path = "/card/caps"
const payload = { perTransaction: "100", perDay: "200", expectedRevision: "1" }

describe("card request orchestration", () => {
  it("sends no HTTP when the durable prepare fails", async () => {
    const f = fixture()
    await f.commands.ready
    f.backend.failing.commits = true
    const flow = openCardFlow(f.deps)
    await flow.submit("PUT", path, payload)
    expect(f.fetcher).not.toHaveBeenCalled()
    expect(flow.state.get()).toMatchObject({
      phase: "refused",
      failure: { code: "card.storageUnavailable" },
    })
  })
  it("restores a crash after prepare as unknown and blocks a second submission", async () => {
    const f = fixture()
    const intent = f.gateway.signIntent("PUT", path, session, signer, "original", payload, "280")
    const command: CardCommand = {
      id: "original",
      authVersion: "1",
      method: "PUT",
      path,
      intent,
      state: "prepared",
    }
    await f.commands.apply(command.id, { type: "prepare", command })
    const restored = createCardCommands(openDatabase(f.backend))
    const flow = openCardFlow({ ...f.deps, commands: restored })
    await flow.resume()
    await flow.submit("PUT", path, { ...payload, perDay: "500" })
    expect(flow.state.get()).toMatchObject({ requestRef: "original", phase: "unknown" })
    expect(f.fetcher).not.toHaveBeenCalled()
    expect(f.deps.requestRef).not.toHaveBeenCalled()
    expect((await loadRecords(restored.view))[0]?.intent).toEqual(intent)
  })
  it("persists before HTTP and blocks a second submit while the first response is pending", async () => {
    const f = fixture()
    let complete!: (response: Response) => void
    f.fetcher.mockImplementation(async () => {
      expect((await loadRecords(f.commands.view))[0]).toMatchObject({
        state: "prepared",
        authVersion: "1",
      })
      return new Promise<Response>((resolve) => {
        complete = resolve
      })
    })
    const flow = openCardFlow(f.deps)
    const first = flow.submit("PUT", path, payload)
    await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledTimes(1))
    await flow.submit("PUT", path, payload)
    complete(Response.json({ operation: "op-1", status: "pending" }))
    await first
    expect(f.fetcher).toHaveBeenCalledTimes(1)
    expect(flow.state.get()).toMatchObject({ phase: "pending", operation: "op-1" })
    expect(f.refresh).toHaveBeenCalledTimes(1)
  })
  it.each([404, 409])(
    "keeps HTTP %s uncertain until an exact authoritative expired receipt",
    async (status) => {
      const f = fixture()
      f.fetcher.mockResolvedValueOnce(new Response("", { status }))
      const flow = openCardFlow(f.deps)
      await flow.submit("PUT", path, payload)
      expect(flow.state.get().phase).toBe("unknown")
      const command = (await loadRecords(f.commands.view))[0]!
      f.fetcher.mockImplementationOnce(async (_url, init) => {
        const body = JSON.parse(String(init?.body))
        expect(body).toEqual({
          method: command.method,
          path: command.path,
          authVersion: "1",
          intent: command.intent,
        })
        return Response.json({
          kind: "not_accepted",
          accepted: false,
          authoritative: true,
          error: "intent_expired",
          intentDigest: cardDigest(
            cardIntentBytes(command.method, command.path, session.holderId, "1", command.intent),
          ),
        })
      })
      await flow.check()
      expect(flow.state.get().phase).toBe("refused")
      expect((await loadRecords(f.commands.view))[0]?.state).toBe("refused")
      expect(f.refresh).toHaveBeenCalledTimes(1)
    },
  )
  it("keeps a mismatched receipt unknown and resolves an exact accepted receipt", async () => {
    const f = fixture()
    f.fetcher.mockRejectedValueOnce(new Error("offline"))
    const flow = openCardFlow(f.deps)
    await flow.submit("PUT", path, payload)
    f.fetcher.mockResolvedValueOnce(
      Response.json({
        kind: "not_accepted",
        accepted: false,
        authoritative: true,
        error: "intent_expired",
        intentDigest: cardDigest(new Uint8Array()),
      }),
    )
    await flow.check()
    expect(flow.state.get()).toMatchObject({
      phase: "unknown",
      failure: { code: "card.intentConflict" },
    })
    const command = (await loadRecords(f.commands.view))[0]!
    f.fetcher.mockResolvedValueOnce(
      Response.json({
        kind: "operation",
        operation: "op-1",
        status: "complete",
        intentDigest: cardDigest(
          cardIntentBytes(command.method, command.path, session.holderId, "1", command.intent),
        ),
      }),
    )
    await flow.check()
    expect(flow.state.get().phase).toBe("completed")
    expect((await loadRecords(f.commands.view))[0]?.state).toBe("completed")
    expect(f.refresh).toHaveBeenCalledTimes(2)
  })
  it.each(["signer", "session"] as const)(
    "recovers a %s failure without an unhandled rejection or stuck submit",
    async (failure) => {
      const f = fixture()
      const flow = openCardFlow({
        ...f.deps,
        ...(failure === "signer"
          ? {
              signer: {
                ...signer,
                sign() {
                  throw new WalletError("account.locked")
                },
              },
            }
          : {
              session: {
                ...f.deps.session,
                ready: async () => {
                  throw new WalletError("account.locked")
                },
              },
            }),
      })
      await expect(flow.submit("PUT", path, payload)).resolves.toBeUndefined()
      expect(flow.state.get()).toMatchObject({
        phase: "refused",
        failure: { code: "account.locked" },
      })
      expect(f.fetcher).not.toHaveBeenCalled()
    },
  )
})
