// @vitest-environment node
import { Fr } from "@aztec-labs/aztec.js/fields"
import { describe, expect, it } from "vitest"
import { deriveVaultSecrets } from "../../src/card/derivations"
import {
  createCardVaultClient,
  DEFAULT_DELAYS,
  EXIT_DELAY_SECONDS,
  REQUEST_WINDOW_SECONDS,
  USER_CHANGE_DELAY_SECONDS,
  type VaultChain,
  type VaultWiring,
} from "../../src/card/vaultClient"

const WIRING: VaultWiring = {
  token: "0xtoken",
  batcher: "0xbatcher",
  signerRegistry: "0xregistry",
  delays: DEFAULT_DELAYS,
}
const RID = new Fr(99n)

function recorder(time = 1_000, controllerIndex = 3) {
  const calls: { method: string; args: unknown[] }[] = []
  const deployed: unknown[] = []
  const transfers: bigint[] = []
  const chain: VaultChain = {
    l2Time: async () => time,
    deployVault: async (args) => {
      deployed.push(args)
      return { address: "0xvault", txHash: "0xdeploy" }
    },
    controllerIndex: async () => controllerIndex,
    callVault: async (_v, method, args) => {
      calls.push({ method, args })
      return { txHash: "0xtx" }
    },
    transferToVault: async (_v, amount) => {
      transfers.push(amount)
      return { txHash: "0xfund" }
    },
  }
  return { client: createCardVaultClient(chain, { randomField: () => RID, wiring: async () => WIRING }), calls, deployed, transfers }
}

describe("CardVaultClient", () => {
  it("deploys with the derived values in the constructor's order of meaning", async () => {
    const { client, deployed } = recorder()
    const s = await deriveVaultSecrets(new Fr(5n), 0)
    await client.deploy(s, { perTxn: 10n, perDay: 20n })
    expect(deployed[0]).toMatchObject({
      salt: s.vaultSalt,
      authKeyHash: s.authKey.hash,
      recoveryHash: s.recoveryHash,
      controllerSalt: s.controllerSalt,
      cardSalt: s.cardSalt,
      caps: { perTxn: 10n, perDay: 20n },
      wiring: WIRING,
      secretKey: s.vaultSecret,
    })
  })

  it("applies a co-signed request at its window, with no change delay", async () => {
    const { client, calls } = recorder(1_000)
    const sent = await client.requestWithdrawal("0xv", 50n)
    expect(calls[0]).toEqual({ method: "request_withdrawal", args: [RID, 50n, 3n] })
    expect(sent.requestId).toBe(RID)
    expect(sent.effectiveAt).toBe(1_000 + REQUEST_WINDOW_SECONDS)
    const card = await client.requestCard("0xv", "0xc")
    expect(calls[1]).toEqual({ method: "request_card", args: [RID, "0xc", 3n] })
    expect(card.effectiveAt).toBe(1_000 + REQUEST_WINDOW_SECONDS)
  })

  it.each([
    ["setCaps", (c: ReturnType<typeof recorder>["client"]) => c.setCaps("0xv", { perTxn: 1n, perDay: 2n }), "set_caps", [{ per_txn: 1n, per_day: 2n }, 3n]],
    ["setController", (c: ReturnType<typeof recorder>["client"]) => c.setController("0xv", "0xn"), "set_controller", ["0xn", 3n]],
    ["addCardDirect", (c: ReturnType<typeof recorder>["client"]) => c.addCardDirect("0xv", "0xc"), "add_card_direct", ["0xc", 3n]],
    ["setSignerRegistry", (c: ReturnType<typeof recorder>["client"]) => c.setSignerRegistry("0xv", "0xr"), "set_signer_registry", ["0xr", 3n]],
  ])("applies direct change %s after the window plus USER_CHANGE_DELAY", async (_n, call, method, args) => {
    const { client, calls } = recorder(2_000)
    const sent = await call(client)
    expect(calls[0]).toEqual({ method, args })
    expect(sent.effectiveAt).toBe(2_000 + REQUEST_WINDOW_SECONDS + USER_CHANGE_DELAY_SECONDS)
  })

  it("recovers with the recovery secret as a direct change", async () => {
    const { client, calls } = recorder(0)
    const secret = new Fr(77n)
    const sent = await client.recover("0xv", "0xnew", secret)
    // The recovery secret is the authority: no controller index.
    expect(calls[0]).toEqual({ method: "recover", args: ["0xnew", secret] })
    expect(sent.effectiveAt).toBe(REQUEST_WINDOW_SECONDS + USER_CHANGE_DELAY_SECONDS)
  })

  it("pays an exit EXIT_DELAY after its request window, and completes by exit index", async () => {
    const { client, calls } = recorder(500)
    const exit = await client.requestExit("0xv", 40n)
    expect(calls[0]).toEqual({ method: "request_exit", args: [40n, 3n] })
    expect(exit.payoutAt).toBe(500 + REQUEST_WINDOW_SECONDS + EXIT_DELAY_SECONDS)
    await client.completeExit("0xv", 2, 40n)
    expect(calls[1]).toEqual({ method: "complete_exit", args: [2n, 40n, true, 3n] })
  })

  it("uses the Card API's delays for the effect time", async () => {
    const calls: unknown[] = []
    const chain: VaultChain = {
      l2Time: async () => 0,
      deployVault: async () => ({ address: "0x", txHash: "0x" }),
      controllerIndex: async () => 0,
      callVault: async (...a) => {
        calls.push(a)
        return { txHash: "0x" }
      },
      transferToVault: async () => ({ txHash: "0x" }),
    }
    const client = createCardVaultClient(chain, {
      randomField: () => RID,
      wiring: async () => ({ ...WIRING, delays: { ...DEFAULT_DELAYS, requestWindow: 10, userChange: 20, exit: 30 } }),
    })
    expect((await client.setCaps("0xv", { perTxn: 1n, perDay: 2n })).effectiveAt).toBe(30)
    expect((await client.requestExit("0xv", 1n)).payoutAt).toBe(40)
  })

  it("funds with one token transfer and refuses a zero amount", async () => {
    const { client, transfers } = recorder()
    await client.fund("0xv", 5n)
    expect(transfers).toEqual([5n])
    expect(() => client.fund("0xv", 0n)).toThrow(expect.objectContaining({ code: "card.badAmount" }))
  })
})
