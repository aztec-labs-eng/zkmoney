// @vitest-environment node
import { describe, expect, it } from "vitest"
import { AztecVaultChain, UNITS_PER_CENT, type VaultContracts, type VaultMethod } from "../../src/card/aztecVaultChain"

const keys = { secret: "0x01", recoveryKey: { x: 7n, y: 8n } }
const config = {
  cosigner: { x: 1n, y: 2n },
  locker: { x: 3n, y: 4n },
  token: "0xtoken",
  batcher: "0xbatcher",
  signerRegistry: "0xregistry",
}

function setup(views: Record<string, unknown> = {}) {
  const sent: { method: VaultMethod; args: unknown[]; movesTokens: boolean }[] = []
  const deployed: unknown[][] = []
  const transfers: bigint[] = []
  const contracts: VaultContracts = {
    addressOf: async () => "0xvault",
    deploy: async (_k, args) => (deployed.push(args), "0xvault"),
    isDeployed: async () => true,
    send: async (_a, method, args, o) => void sent.push({ method, args, movesTokens: o.movesTokens }),
    view: async (_a, _k, m, args) => {
      const v = views[m]
      return typeof v === "function" ? v(...args) : v
    },
    tokenBalance: async () => 5n * UNITS_PER_CENT + 3n,
    transferToVault: async (_a, n) => void transfers.push(n),
  }
  const chain = new AztecVaultChain(contracts, config, () => "0xctl", { perTxnCap: 10n, perDayCap: 20n })
  return { chain, sent, deployed, transfers }
}

describe("AztecVaultChain argument mapping", () => {
  it("deploys with the constructor arguments in ABI order", async () => {
    const { chain, deployed } = setup()
    await chain.deploy({ ...keys, controller: "0xctl", policy: { perTxnCap: 10n, perDayCap: 20n } })
    expect(deployed[0]).toEqual(["0xctl", 1n, 2n, 3n, 4n, 7n, 8n, "0xtoken", "0xbatcher", 10n, 20n, "0xregistry"])
  })

  it("sends cents for a policy and base units for a deposit", async () => {
    const { chain, sent, transfers } = setup()
    await chain.setPolicy("0xvault", { perTxnCap: 5n, perDayCap: 9n, locked: true })
    await chain.deposit("0xvault", 250n)
    expect(sent[0].args).toEqual([5n, 9n, true, "0xregistry"])
    expect(transfers).toEqual([250n * UNITS_PER_CENT])
  })

  it("maps the card, withdrawal and control calls, and marks the ones that move tokens", async () => {
    const { chain, sent } = setup()
    await chain.addCard("0xvault", 11n, 0n)
    await chain.withdrawFast("0xvault", {
      amount: 100n,
      recipient: "0xme",
      cosignature: { nonce: 5n, expiresAt: 99n, signature: { s: "01", e: "ff".repeat(32) } },
    })
    await chain.requestWithdrawal("0xvault", 7n)
    await chain.repayShortfall("0xvault", 3n)
    await chain.setController("0xvault", "0xnew")
    await chain.recoverControl("0xvault", {
      newController: "0xnew",
      nonce: 6n,
      signature: { s: Buffer.alloc(32, 1), e: Buffer.alloc(32, 2) },
    })
    expect(sent.map((s) => [s.method, s.movesTokens])).toEqual([
      ["add_card", false],
      ["withdraw_fast", true],
      ["request_withdrawal", false],
      ["repay_shortfall", true],
      ["set_controller", false],
      ["recover_control", false],
    ])
    const fast = sent[1].args as [bigint, string, bigint, bigint, number[], number[]]
    expect(fast.slice(0, 4)).toEqual([100n, "0xme", 5n, 99n])
    expect(fast[4]).toHaveLength(32)
    expect(fast[4][31]).toBe(1)
    expect(fast[5].every((b) => b === 255)).toBe(true)
    expect((sent[5].args[2] as number[]).every((b) => b === 1)).toBe(true)
  })

  it("completes a withdrawal with the token balance as the hint", async () => {
    const { chain, sent } = setup()
    await chain.completeWithdrawal("0xvault", keys, 2, "0xme")
    expect(sent[0].args).toEqual([2, "0xme", 5n * UNITS_PER_CENT + 3n])
  })

  it("reads the Vault into cents and probes the cards it was given", async () => {
    const { chain } = setup({
      get_control: { controller: 0xabcn },
      get_policy_count: 2,
      get_policy: (i: number) => ({
        effective_from: 100n,
        per_txn_cap: 5n,
        per_day_cap: 9n,
        locked: i === 1,
        signer_registry: 0n,
      }),
      get_credit: 40n,
      get_shortfall: 0n,
      get_withdrawal_count: 1,
      get_withdrawal: { amount: 6n, requested_at: 50n, done: false },
      has_card: (h: bigint) => h === 11n,
      get_retired: (h: bigint) => ({ exists: h === 12n, value: 77n }),
    })
    const v = await chain.read(keys, [11n, 12n])
    expect(v).toMatchObject({
      controller: "0xabc",
      policy: { locked: true, perTxnCap: 5n },
      cards: [11n],
      retired: [{ cardHash: 12n, retiredAt: 77n }],
      credit: 40n,
      tokensFinal: 5n,
      withdrawals: [{ amount: 6n, requestedAt: 50n }],
    })
  })
})
