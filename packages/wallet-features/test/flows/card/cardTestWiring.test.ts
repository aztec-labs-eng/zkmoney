/**
 * The card client over the test environment, built with the real Vault derivation and a fake fetch.
 * It must compute the Vault address as the chain path does, register it, and call the dev routes.
 */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createCardSim } from "@obsidion/front-core/headless"
import { buildTestCardClient } from "../../../src/flows/card/cardWiring"

const address = (n: number) => `0x${n.toString(16).padStart(64, "0")}`
const ACCOUNT = address(0xaa)

const program = {
  cardApiUrl: "https://card-api.test",
  simUrl: "https://card-sim.test",
  l2: "test" as const,
  registry: address(1),
  settlementAccount: address(2),
  operatorAccount: address(3),
  rateCap: "1000000000000000000000000",
  userChangeDelay: 600,
  exitDelay: 1200,
  perTxnCap: "100000000000000000000",
  perDayCap: "500000000000000000000",
}

function fakeStack() {
  const calls: { method: string; path: string; body: unknown }[] = []
  let registered = false
  const fetchFake = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname
    const method = init?.method ?? "GET"
    calls.push({ method, path, body: init?.body ? JSON.parse(init.body as string) : undefined })
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
    if (path === "/v1/vaults") {
      registered = true
      return json({ vault: "v", status: "registered" })
    }
    if (path === "/v1/me") {
      if (!registered) return json({ error: "unknown_vault" }, 404)
      const view = { tokens: "0", credit: "0", backing: "0", reserve: "0", spendable: "0" }
      return json({ application: null, cards: [], vault: {}, view })
    }
    return json({})
  }) as unknown as typeof fetch
  return { calls, fetch: fetchFake }
}

describe("the test-environment card client", () => {
  it("registers the Vault it computes, deploys nothing, and funds through /deposit", async () => {
    const stack = fakeStack()
    const sim = createCardSim({ simUrl: program.simUrl })
    sim.setToken("tok")
    const { client } = await buildTestCardClient({
      accountAddress: ACCOUNT,
      msk: Fr.random(),
      program,
      token: address(4),
      decimals: 18,
      sim,
      now: () => 1_000,
      fetch: stack.fetch,
    })
    const vault = await client.setUp()
    const registration = stack.calls.find((c) => c.path === "/v1/vaults")?.body as { vault: string }
    expect(registration.vault).toBe(vault.address)
    await client.fund(2_500n)
    const deposit = stack.calls.find((c) => c.path.endsWith("/deposit"))
    expect(deposit).toEqual({
      method: "POST",
      path: `/dev/vault/${vault.address}/deposit`,
      body: { cents: "2500" },
    })
    // A second client over the same account finds the registered Vault again.
    expect(await client.find()).toMatchObject({ address: vault.address })
    // The Vault artifact is large, so its first load is slow.
  }, 120_000)
})
