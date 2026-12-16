import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { beforeEach, describe, expect, it, vi } from "vitest"

type Op = { kind: string; amount?: bigint; additionalScopes?: unknown[]; to?: unknown }
const sent: { operations: Op[]; resolver: unknown }[] = []

// The wallet's Oxide send is the platform's; this test checks what the card client asks it to send.
vi.mock("@obsidion/sdk", () => ({
  ServiceBase: class {
    constructor(protected wallet: unknown) {}
    sendAndWait(
      init: () => Promise<unknown>,
      build: (d: { txHash: string }) => unknown,
    ): { txPromise: Promise<unknown> } {
      return { txPromise: init().then(() => build({ txHash: "0xabc" })) }
    }
  },
  buildTeeOperation: vi.fn(async (_ctx: unknown, _sender: unknown, args: { operations: Op[]; resolveSpendMetadata: unknown }) => {
    sent.push({ operations: args.operations, resolver: args.resolveSpendMetadata })
    return { batchCall: {}, sendOpts: {} }
  }),
}))

const { VaultService } = await import("../src/vault.js")
const { vaultKeysOf } = await import("../src/derive.js")

const MAX = 1000n
const addr = (n: bigint) => new AztecAddress(new Fr(n))
const program = {
  token: addr(11n),
  registry: addr(12n),
  pca: addr(13n),
  unitsPerCent: 100n,
  maxTransferUnits: MAX,
}

function service(node: unknown = {}) {
  const wallet = {
    registerContract: vi.fn(async () => {}),
    getDefaultSendOptions: vi.fn(async () => ({ from: addr(1n) })),
    node,
  }
  const account = {
    getAddress: () => addr(1n),
    makeSpendMetadataResolver: async () => async () => ({}),
    makeDepositSpendMetadataResolver: async () => async () => ({}),
  }
  const tokenContract = {
    methods: { transfer: () => ({ with: () => ({}) }) },
    artifact: { functions: [] },
  }
  return new VaultService({
    wallet,
    account,
    tokenContract,
    teeSigner: {},
    program,
  } as never)
}

beforeEach(() => {
  sent.length = 0
})

describe("VaultService", () => {
  it("creates the Vault and funds it in one transaction: one deploy call, then the transfers", async () => {
    const keys = await vaultKeysOf(new Fr(9n), 0)
    const out = await service().createAndFundVault(keys, 2n * MAX)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.operations.map((o) => o.kind)).toEqual(["outerCall", "transfer", "transfer"])
    expect(sent[0]!.operations[1]!.amount).toBe(MAX)
    expect(sent[0]!.operations[0]!.additionalScopes).toEqual([out.address])
    expect(sent[0]!.operations[1]!.to).toEqual(out.address)
    expect(out.deposited).toBe(2n * MAX)
  })

  it("sends the rest of a larger amount in deposits, at most 3 transfers each", async () => {
    const keys = await vaultKeysOf(new Fr(9n), 0)
    await service().createAndFundVault(keys, 6n * MAX + 5n)
    // Two transfers go with the deploy. The other four and the 5 units go in deposits of up to 3 transfers.
    const transfers = sent.map((s) => s.operations.filter((o) => o.kind === "transfer").map((o) => o.amount))
    expect(transfers[0]).toEqual([MAX, MAX])
    expect(transfers.slice(1).flat()).toEqual([MAX, MAX, MAX, MAX, 5n])
    expect(transfers.slice(1).every((t) => t.length <= 3)).toBe(true)
    expect(transfers.flat().reduce<bigint>((total, a) => total + (a ?? 0n), 0n)).toBe(6n * MAX + 5n)
  })

  it("makes a deposit a plain transfer with no Vault call", async () => {
    await service().deposit(addr(77n), MAX + 1n)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.operations.map((o) => o.kind)).toEqual(["transfer", "transfer"])
  })

  it("numbers a new exit from the chain: 0 with none, 1 after the first is done, a refusal while one is open", async () => {
    const { exitNullifier, EXIT_OPEN, EXIT_DONE } = await import("../src/exit.js")
    const keys = await vaultKeysOf(new Fr(9n), 0)
    const requested: unknown[][] = []
    const vault = {
      address: addr(55n),
      keys,
      contract: { methods: { request_exit: (...a: unknown[]) => (requested.push(a), { with: () => ({}) }) } },
    } as never
    const siloed = await exitNullifier(addr(55n), keys.secretKey)
    const nodeWith = async (marks: [bigint, number][]) => {
      const set = new Set((await Promise.all(marks.map(([k, i]) => siloed(k, i)))).map((f) => f.toString()))
      return { getNullifierMembershipWitness: async (_: string, n: Fr) => (set.has(n.toString()) ? {} : undefined) }
    }
    await service(await nodeWith([])).requestExit(vault, 5n)
    await service(await nodeWith([[EXIT_OPEN, 0], [EXIT_DONE, 0]])).requestExit(vault, 5n)
    expect(requested.map((a) => a[1])).toEqual([0, 1])
    await expect(service(await nodeWith([[EXIT_OPEN, 0]])).requestExit(vault, 5n)).rejects.toThrow(/still open/)
  })

  it("closes a short exit with close_exit and no other call", async () => {
    const closed: unknown[][] = []
    const vault = {
      address: addr(55n),
      keys: await vaultKeysOf(new Fr(9n), 0),
      contract: { methods: { close_exit: (...a: unknown[]) => (closed.push(a), {}) } },
    } as never
    const out = await service().closeExit(vault)
    expect(closed).toEqual([[]])
    expect(out.txHash).toBe("0xabc")
  })

  it("spends the Vault's notes through an outer call that has the Vault in scope", async () => {
    const svc = service()
    const keys = await vaultKeysOf(new Fr(9n), 0)
    const vault = {
      address: addr(55n),
      keys,
      contract: {
        methods: {
          withdraw: () => ({ with: () => ({}) }),
          finish_exit: () => ({ with: () => ({}) }),
        },
      },
    } as never
    const cosig = { nonce: 1n, expiry: 2n, key: { x: new Uint8Array(32), y: new Uint8Array(32) }, sig: new Uint8Array(64) }
    await svc.withdraw(vault, 5n, cosig)
    await svc.finishExit(vault, 5n)
    expect(sent.map((s) => s.operations.map((o) => o.kind))).toEqual([["outerCall"], ["outerCall"]])
    expect(sent[0]!.operations[0]!.additionalScopes).toEqual([addr(55n)])
    expect(typeof sent[0]!.resolver).toBe("function")
  })
})
