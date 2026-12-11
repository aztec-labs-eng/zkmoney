import { describe, expect, it } from "vitest"
import { centsToTokenUnits, createVaultAccess, type VaultContract } from "../../src/card/vault.js"

type Sent = { name: string; args: unknown[] }

function fakeContract(reads: Record<string, (...args: unknown[]) => unknown>) {
  const sent: Sent[] = []
  const contract: VaultContract = {
    methods: new Proxy({} as VaultContract["methods"], {
      get:
        (_t, name: string) =>
        (...args: unknown[]) => ({
          send: async () => {
            sent.push({ name, args })
          },
          simulate: async () => ({ result: reads[name]?.(...args) }),
        }),
    }),
  }
  return { contract, sent }
}

const policy = (version: number, locked = false) => ({
  version,
  effective_from: 5n,
  txn_cap: 1000n,
  day_cap: 2000n,
  locked,
  registry: "0xreg",
})

function access(reads: Record<string, (...args: unknown[]) => unknown>) {
  const { contract, sent } = fakeContract(reads)
  const transfers: bigint[] = []
  const vault = createVaultAccess({
    address: "0xvault",
    contract,
    callOptions: {},
    balances: async () => ({ final: 1n, latest: 2n }),
    transfer: async (units) => {
      transfers.push(units)
    },
    signatureLimbs: (s) => [s],
  })
  return { vault, sent, transfers }
}

describe("createVaultAccess", () => {
  it("finds the newest policy and writes the next version with the lock set", async () => {
    const policies = [policy(0), policy(1), policy(2)]
    const { vault, sent } = access({
      get_policy: (v) => {
        const p = policies[v as number]
        return p ? [true, p] : [false, policy(v as number)]
      },
    })
    await vault.setLock(true)
    expect(sent).toEqual([{ name: "set_policy", args: [2, 1000n, 2000n, true, "0xreg"] }])
  })

  it("lists cards until one is missing", async () => {
    const { vault } = access({
      get_card: (i) =>
        (i as number) < 2
          ? [true, { index: i, card: 10n + BigInt(i as number), effective_from: 0n }]
          : [false, {}],
    })
    expect((await vault.cards()).map((c) => c.card)).toEqual([10n, 11n])
  })

  it("sends a co-signed withdrawal with the entry fields and limbs", async () => {
    const { vault, sent } = access({})
    await vault.withdrawCosigned({
      amountCents: 100n,
      nonce: 7n,
      expiry: 9n,
      signature: "ab",
      cosigner: { keyX: 1n, keyY: 2n, expiresAt: 3n },
    })
    expect(sent[0]).toEqual({
      name: "withdraw_cosigned",
      args: [100n, 7n, 9n, ["ab"], { key_x: 1n, key_y: 2n, batcher: 0n, expires_at: 3n }],
    })
  })

  it("requests an independent withdrawal, reads amounts and funds in token units", async () => {
    const { vault, sent, transfers } = access({
      get_amounts: () => [5n, 6n, 7n],
      get_pending_withdrawals: () => 40n,
    })
    await vault.requestWithdrawal(3n, 40n)
    await vault.addCard(1, 99n)
    await vault.fund(250n)
    expect(sent.map((s) => s.name)).toEqual(["request_withdrawal", "add_card"])
    expect(transfers).toEqual([centsToTokenUnits(250n)])
    expect(await vault.amounts()).toEqual({ cardCredit: 5n, shortfall: 6n, repaid: 7n })
    expect(await vault.pendingWithdrawals()).toBe(40n)
  })
})
