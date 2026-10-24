import { beforeEach, describe, expect, it, vi } from "vitest"

const chain = vi.hoisted(() => ({
  state: "0xsigned-over" as string,
  uses: 0,
  order: [] as string[],
  prepareRecordUpdate: vi.fn(),
  check: vi.fn(),
  bootstrap: vi.fn(async (..._args: unknown[]) => ({ payload: { built: true }, sendOptions: {} })),
}))
vi.mock("../../src/services/metadataMigration.js", async (original) => ({
  ...(await original<typeof import("../../src/services/metadataMigration.js")>()),
  readOrdinaryDepositFee: async () => 2n,
  readMetadataDestinationState: async () => chain.state,
  prepareRecordUpdate: chain.prepareRecordUpdate,
  restoreRecordUpdate: async (raw: string) => JSON.parse(raw),
  checkRecordUpdate: chain.check,
}))
vi.mock("../../src/services/migrationBootstrap.js", () => ({
  prepareMigrationBootstrap: chain.bootstrap,
  claimFpcIdentitySubscribed: async () => false,
}))
vi.mock("../../src/services/claimSponsor.js", () => ({
  claimFpcSubscriptionUses: async () => chain.uses,
  hasClaimFpcSubscription: async () => false,
}))
vi.mock("@oxide/l1-contracts", async (original) => ({
  ...(await original<typeof import("@oxide/l1-contracts")>()),
  encodeUserRecordMetadata: () => "0xrecord",
  userRecordStateHash: () => "0xcurrent",
}))

import { StalePlanError } from "../../src/services/metadataMigration.js"
import {
  MetadataMigrationService,
  type MetadataMigrationSource,
} from "../../src/services/MetadataMigrationService.js"

const OWNER = "0x00000000000000000000000000000000000000a1"
const REGISTRY = "0x00000000000000000000000000000000000000a2"
const NAME_PORTAL = "0x00000000000000000000000000000000000000a3"
const FPC = "0x00000000000000000000000000000000000000a4"
const PASSKEY = { qx: "0x01", qy: "0x02" }

type Progress = (approved: number, total: number) => Promise<void>

function fixture(options: object = {}) {
  const fpc = { equals: () => true, toString: () => FPC }
  const source = {
    identity: "frozen-source",
    state: vi.fn(async (): Promise<"frozen" | "empty"> => "frozen"),
    prepareRemaining: vi.fn(
      async (_minimum: bigint, opts: { signal?: AbortSignal; onApproval?: Progress }) => {
        opts.signal?.throwIfAborted()
        chain.order.push("later batches")
      },
    ),
  }
  const signRecordUpdate = vi.fn(async (_userOpHash: string, _stateHash: string) => "0xassertion")
  const sendTx = vi.fn(
    async (_payload: unknown, opts: { onTxHash(hash: string): Promise<void> }) => {
      await opts.onTxHash("0xtx")
    },
  )
  const service = new MetadataMigrationService({
    source: source as unknown as MetadataMigrationSource,
    owner: OWNER,
    record: { rollupVersion: 7n },
    destination: {
      token: "0x00000000000000000000000000000000000000b0",
      rollupVersion: 7n,
      metadataRegistry: REGISTRY,
      namePortal: NAME_PORTAL,
    },
    bootstrap: { fpcAddress: fpc, user: fpc, railId: 0 },
    registered: { fpcAddress: fpc, user: fpc, railId: 1 },
    wallet: { node: { getNodeInfo: async () => ({ rollupVersion: 7 }) }, sendTx },
    client: { getBlockNumber: async () => 100n },
    nameClaim: async () => ({ kind: "nameClaim" }),
    recordPasskey: PASSKEY,
    signRecordUpdate,
    ...options,
  } as never)
  const saveDraft = vi.fn(async (draft: string) => {
    chain.order.push(`draft ${Object.keys(JSON.parse(draft)).join(",")}`)
  })
  return { service, source, fpc, signRecordUpdate, sendTx, saveDraft }
}

beforeEach(() => {
  chain.state = "0xsigned-over"
  chain.uses = 0
  chain.order = []
  chain.bootstrap.mockClear()
  chain.prepareRecordUpdate.mockReset()
  chain.prepareRecordUpdate.mockImplementation(
    async (args: { sign(userOpHash: string, stateHash: string): Promise<unknown> }) => {
      chain.order.push("record update")
      const assertion = await args.sign("0xophash", chain.state)
      return {
        update: { userOpHash: "0xophash" },
        expectedStateHash: chain.state,
        assertion,
        operation: { built: true },
      }
    },
  )
  chain.check.mockReset()
  chain.check.mockImplementation(
    async (_client: unknown, _destination: unknown, signed: { expectedStateHash: string }) => {
      chain.order.push("check")
      if (signed.expectedStateHash !== chain.state)
        throw new StalePlanError("The account's record changed; prepare the upgrade again")
      return { ...signed, operation: { built: true } }
    },
  )
})

describe("preparing an upgrade", () => {
  it("saves its coordinates, then signs the record update before planning the batches", async () => {
    const { service, saveDraft, signRecordUpdate, fpc } = fixture()

    const plan = JSON.parse(await service.prepare(undefined, saveDraft))

    expect(chain.order).toEqual(["draft day,nonce", "record update", "later batches"])
    expect(chain.prepareRecordUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ owner: OWNER, fpc, passkey: PASSKEY }),
    )
    expect(signRecordUpdate).toHaveBeenCalledWith("0xophash", "0xsigned-over")
    expect(plan).toMatchObject({ sourceState: "frozen", fromBlock: "100" })
    expect(JSON.parse(plan.recordUpdate)).toMatchObject({
      update: { userOpHash: "0xophash" },
      expectedStateHash: "0xsigned-over",
      assertion: "0xassertion",
    })
    expect(chain.bootstrap).toHaveBeenCalledWith(
      expect.objectContaining({
        recordUpdate: expect.objectContaining({ assertion: "0xassertion" }),
        sponsorship: { kind: "bootstrap", gate: { kind: "nameClaim" } },
      }),
    )
  })

  it("counts every approval before the first, the record update first", async () => {
    const { service, source } = fixture()
    Object.assign(source, {
      quote: async () => ({ movable: 30n, stranded: 0n, waiting: 0n, batches: 3 }),
    })
    source.prepareRemaining.mockImplementation(async (_minimum, opts) => {
      for (const approved of [0, 1, 2, 3]) await opts.onApproval!(approved, 3)
    })
    const progress: [number, number][] = []

    await service.prepare(
      undefined,
      async () => {},
      undefined,
      async (approved, total) => {
        progress.push([approved, total])
        if (!approved) expect(chain.order).toEqual([])
      },
    )

    expect(progress).toEqual([
      [0, 4],
      [1, 4],
      [1, 4],
      [2, 4],
      [3, 4],
      [4, 4],
    ])
  })

  it("quotes the approvals preparing then asks for, every batch at the ordinary fee", async () => {
    const { service, source } = fixture()
    const quoteSource = vi.fn(async () => ({ movable: 30n, stranded: 0n, waiting: 0n, batches: 3 }))
    Object.assign(source, { quote: quoteSource })
    const totals: number[] = []

    const quote = await service.quote()
    await service.prepare(
      undefined,
      async () => {},
      undefined,
      async (_approved, total) => {
        totals.push(total)
      },
    )

    expect(quote).toEqual({ movable: 30n, stranded: 0n, waiting: 0n, batches: 3, approvals: 4 })
    expect(quoteSource).toHaveBeenCalledWith({ first: 2n + 1n, later: 2n + 1n })
    expect(totals[0]).toBe(quote.approvals)
    expect(await service.quote({ registrationSettled: true })).toMatchObject({ approvals: 3 })
  })

  it("counts no approval for a batch that asks none", async () => {
    const { service, source } = fixture()
    Object.assign(source, {
      quote: async () => ({ movable: 30n, stranded: 0n, waiting: 0n, batches: 2, approvals: 1 }),
    })
    source.prepareRemaining.mockImplementation(async (_minimum, opts) => {
      await opts.onApproval!(0, 1)
      await opts.onApproval!(1, 1)
    })
    const progress: [number, number][] = []

    const quote = await service.quote()
    await service.prepare(
      undefined,
      async () => {},
      undefined,
      async (approved, total) => void progress.push([approved, total]),
    )

    expect(quote.approvals).toBe(2)
    expect(progress).toEqual([
      [0, 2],
      [1, 2],
      [1, 2],
      [2, 2],
    ])
  })

  it("signs no record update while the record is current with recurring sponsorship", async () => {
    chain.uses = 1
    chain.state = "0xcurrent"
    const { service, source, signRecordUpdate } = fixture()
    Object.assign(source, {
      quote: async () => ({ movable: 30n, stranded: 0n, waiting: 0n, batches: 3 }),
    })
    const totals: number[] = []

    const quote = await service.quote()
    const plan = JSON.parse(
      await service.prepare(
        undefined,
        async () => {},
        undefined,
        async (_approved, total) => {
          totals.push(total)
        },
      ),
    )

    expect(quote).toMatchObject({ approvals: 3 })
    expect(totals[0]).toBe(3)
    expect(plan).not.toHaveProperty("recordUpdate")
    expect(chain.prepareRecordUpdate).not.toHaveBeenCalled()
    expect(signRecordUpdate).not.toHaveBeenCalled()
    expect(chain.bootstrap).not.toHaveBeenCalled()
    expect(source.prepareRemaining).toHaveBeenCalledOnce()
  })

  // A run with nothing to move quotes no source, so its sheet counts the record update alone.
  it("counts the record update as one approval until the record is current with recurring sponsorship", async () => {
    expect(await fixture().service.consentApprovals()).toBe(1)
    chain.state = "0xcurrent"
    expect(await fixture().service.consentApprovals()).toBe(1)
    chain.uses = 1
    expect(await fixture().service.consentApprovals()).toBe(0)
    chain.state = "0xstale"
    expect(await fixture().service.consentApprovals()).toBe(1)
  })

  it("plans every batch at the ordinary fee beside the plan's own coordinates", async () => {
    const { service, source } = fixture()

    const plan = JSON.parse(await service.prepare(undefined, async () => {}))

    expect(source.prepareRemaining).toHaveBeenCalledWith(3n, {
      depositFee: 2n,
      reserved: [{ day: plan.day, nonce: plan.nonce }],
      signal: undefined,
      onApproval: undefined,
    })
  })

  it("resumes a draft at its coordinates", async () => {
    const { service, source, saveDraft } = fixture()

    const plan = await service.prepare(JSON.stringify({ day: 3, nonce: 9 }), saveDraft)

    expect(saveDraft).not.toHaveBeenCalled()
    expect(JSON.parse(plan)).toMatchObject({ day: 3, nonce: 9 })
    expect(source.prepareRemaining).toHaveBeenCalledWith(
      3n,
      expect.objectContaining({ reserved: [{ day: 3, nonce: 9 }] }),
    )
  })

  it("stops before the batches' approvals once cancelled", async () => {
    const { service, saveDraft } = fixture()
    const cancel = new AbortController()
    chain.prepareRecordUpdate.mockImplementationOnce(async () => {
      cancel.abort()
      return { update: {}, expectedStateHash: chain.state, assertion: "0x", operation: {} }
    })

    await expect(service.prepare(undefined, saveDraft, cancel.signal)).rejects.toThrow()

    expect(chain.order).not.toContain("later batches")
    expect(chain.bootstrap).not.toHaveBeenCalled()
  })
})

describe("a saved plan", () => {
  const plan = (service: MetadataMigrationService) => service.prepare(undefined, async () => {})

  it("is stale before publication once the destination record moved", async () => {
    const raw = await plan(fixture().service)
    const fresh = fixture()
    chain.bootstrap.mockClear()
    chain.state = "0xmoved"

    await expect(fresh.service.ready(raw)).rejects.toBeInstanceOf(StalePlanError)

    expect(chain.bootstrap).not.toHaveBeenCalled()
    expect(fresh.source.prepareRemaining).not.toHaveBeenCalled()
  })

  it("after publication, approves what is missing without checking its record update again", async () => {
    const raw = await plan(fixture().service)
    const fresh = fixture()
    chain.state = "0xpublished"

    await fresh.service.ready(raw, undefined, true)

    expect(chain.check).not.toHaveBeenCalled()
    expect(fresh.source.prepareRemaining).toHaveBeenCalledOnce()
  })

  it("approves funds that reached a source that was empty when it was prepared", async () => {
    const { service, source } = fixture()
    source.state.mockResolvedValue("empty")
    const raw = await service.prepare(undefined, async () => {})
    expect(JSON.parse(raw).sourceState).toBe("empty")
    expect(source.prepareRemaining).not.toHaveBeenCalled()

    await service.ready(raw, undefined, true)

    expect(source.prepareRemaining).toHaveBeenCalledOnce()
  })

  it("is rebuilt from its signed record update before publication, once", async () => {
    const { service } = fixture()
    const raw = await plan(service)
    await service.ready(raw)
    expect(chain.check).not.toHaveBeenCalled()
    const fresh = fixture()
    chain.bootstrap.mockClear()

    await fresh.service.ready(raw)
    await fresh.service.ready(raw)

    expect(chain.check).toHaveBeenCalledOnce()
    expect(chain.bootstrap).toHaveBeenCalledOnce()
  })

  it("broadcasts its prepared transaction, checking the record update again at the hash", async () => {
    const { service, sendTx } = fixture()
    const raw = await plan(service)
    const onTxHash = vi.fn(async (hash: string) => void chain.order.push(`hash ${hash}`))
    chain.order = []

    await service.broadcast(raw, onTxHash)

    expect(sendTx).toHaveBeenCalledWith({ built: true }, expect.anything())
    expect(chain.order).toEqual(["check", "check", "hash 0xtx"])
  })

  it("records no hash once the record update went stale during the send", async () => {
    const { service, sendTx } = fixture()
    const raw = await plan(service)
    sendTx.mockImplementationOnce(async (_payload, opts) => {
      chain.state = "0xmoved"
      await opts.onTxHash("0xtx")
    })
    const onTxHash = vi.fn(async () => {})

    await expect(service.broadcast(raw, onTxHash)).rejects.toBeInstanceOf(StalePlanError)

    expect(onTxHash).not.toHaveBeenCalled()
  })

  it("is stale to broadcast once it holds no record update", async () => {
    chain.uses = 1
    chain.state = "0xcurrent"
    const { service } = fixture()
    const raw = await plan(service)

    await expect(service.broadcast(raw, async () => {})).rejects.toBeInstanceOf(StalePlanError)
  })

  it("is stale when an earlier version prepared it with a metadata-update SIPA", async () => {
    const { service, source } = fixture()
    const raw = JSON.stringify({
      binding: await service.binding(),
      day: 1,
      nonce: 2,
      fromBlock: "100",
      intentData: "0x1234",
      proofs: "0x5678",
      sourceState: "frozen",
      sourceBatch: "batch-1",
    })

    await expect(service.ready(raw)).rejects.toBeInstanceOf(StalePlanError)
    await expect(service.broadcast(raw, async () => {})).rejects.toBeInstanceOf(StalePlanError)
    await expect(service.observe({ plan: raw })).rejects.toBeInstanceOf(StalePlanError)
    expect(source.prepareRemaining).not.toHaveBeenCalled()
  })

  it("refuses a plan for another account or deployment", async () => {
    const { service } = fixture()
    const raw = JSON.stringify({ ...JSON.parse(await plan(service)), binding: "0xother" })

    const ready = service.ready(raw)
    await expect(ready).rejects.toThrow("account or deployment changed")
    await expect(ready).rejects.not.toBeInstanceOf(StalePlanError)
  })
})

it("prepares Savings recovery without a fee-token bootstrap after registration settles", async () => {
  chain.state = "0xcurrent"
  chain.uses = 1
  const f = fixture({ depositDestination: { token: "0x00000000000000000000000000000000000000b1" } })
  const plan = JSON.parse(await f.service.prepare())
  expect(plan).not.toHaveProperty("recordUpdate")
  expect(chain.prepareRecordUpdate).not.toHaveBeenCalled()
  expect(f.source.prepareRemaining).toHaveBeenCalledWith(
    3n,
    expect.objectContaining({ depositFee: 2n }),
  )
  expect(chain.bootstrap).not.toHaveBeenCalled()
})

it("collects Savings approvals before registration without signing another record update", async () => {
  const f = fixture({ depositDestination: { token: "0x00000000000000000000000000000000000000b1" } })
  const plan = JSON.parse(await f.service.prepare())
  expect(plan).toMatchObject({ recoveryOnly: true, sourceState: "frozen" })
  expect(plan).not.toHaveProperty("recordUpdate")
  expect(chain.prepareRecordUpdate).not.toHaveBeenCalled()
  expect(chain.bootstrap).not.toHaveBeenCalled()
  expect(f.source.prepareRemaining).toHaveBeenCalledWith(
    3n,
    expect.objectContaining({ depositFee: 2n }),
  )
})

it("prepares a DAI-bound queue follower without a record update", async () => {
  const f = fixture({ recoveryOnly: true })
  const raw = await f.service.prepare()
  expect(JSON.parse(raw)).toMatchObject({ recoveryOnly: true, sourceState: "frozen" })
  expect(JSON.parse(raw)).not.toHaveProperty("recordUpdate")
  expect(chain.prepareRecordUpdate).not.toHaveBeenCalled()
  expect(chain.bootstrap).not.toHaveBeenCalled()
  expect(f.source.prepareRemaining).toHaveBeenCalledWith(
    3n,
    expect.objectContaining({ depositFee: 2n }),
  )
  // Registration can change before the follower starts without making its plan stale.
  chain.state = "0xcurrent"
  chain.uses = 1
  await f.service.ready(raw)
  expect(chain.check).not.toHaveBeenCalled()
  await expect(f.service.broadcast(raw, async () => {})).rejects.toThrow(
    "Asset recovery cannot broadcast",
  )
})

it("rejects an ordinary-recovery follower whose source is not frozen", async () => {
  const f = fixture({ recoveryOnly: true })
  f.source.state.mockResolvedValue("empty")
  await expect(f.service.prepare()).rejects.toThrow("requires a frozen source")
})
