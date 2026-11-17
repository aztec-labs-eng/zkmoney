import { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { AddressScreener, EnsClient } from "@obsidion/front-core"
import { afterEach, describe, expect, it, vi } from "vitest"
import { predicateScreener, type RecipientsDeps } from "../src/app/recipients"
import { recipientsOf, unusedL1 } from "./support/recipients"

const ADDRESS = "0x00000000000000000000000000000000000000aa"
const FOUND = "0x00000000000000000000000000000000000000bb"
const BASE = 8453
const REASON = { code: "sanctioned", message: "This address is on a sanctions list" }

const screening = (screen: AddressScreener["screen"]) => recipientsOf({ screener: { screen } })
const ensWith = (getEnsAddress: () => Promise<string | null>) =>
  ({ getEnsAddress, getEnsName: () => Promise.resolve(null) } as unknown as EnsClient)

describe("screening an address", () => {
  it.each([
    ["compliant", () => Promise.resolve({ compliant: true as const }), { status: "compliant" }],
    [
      "blocked, with the policy's reason",
      () => Promise.resolve({ compliant: false as const, reason: REASON }),
      { status: "blocked", reason: REASON },
    ],
    ["blocked", () => Promise.resolve({ compliant: false as const }), { status: "blocked" }],
    [
      "an error when no verdict comes",
      () => Promise.reject(new WalletError("timeout")),
      { status: "error", failure: expect.objectContaining({ code: "timeout" }) },
    ],
  ])("answers %s", async (_case, screen, verdict) => {
    expect(await screening(screen).screenAddress({ address: ADDRESS })).toEqual(verdict)
  })

  it("asks again after an error, so a failed screen never stands as a verdict", async () => {
    const screen = vi
      .fn<AddressScreener["screen"]>()
      .mockRejectedValueOnce(new WalletError("timeout"))
      .mockResolvedValue({ compliant: false, reason: REASON })
    const recipients = screening(screen)
    expect((await recipients.screenAddress({ address: ADDRESS })).status).toBe("error")
    expect(await recipients.screenAddress({ address: ADDRESS })).toEqual({
      status: "blocked",
      reason: REASON,
    })
  })

  it("screens an address on the chain it sends from", async () => {
    const recipients = screening((_address, chainId) =>
      Promise.resolve(chainId === BASE ? { compliant: false } : { compliant: true }),
    )
    expect([
      await recipients.screenAddress({ address: ADDRESS }),
      await recipients.screenAddress({ address: ADDRESS, chainId: BASE }),
    ]).toEqual([{ status: "compliant" }, { status: "blocked" }])
  })

  it("refuses text that is not an address", async () => {
    await expect(recipientsOf().screenAddress({ address: "ada.eth" })).rejects.toMatchObject({
      code: "invariant",
    })
  })
})

describe("the build's screener", () => {
  const ARMED = {
    VITE_PREDICATE_VERIFICATION_HASH: "x-managed-policy-abc",
    VITE_PREDICATE_CHAIN: "ethereum",
    VITE_PREDICATE_BASE_URL: "https://wallet.example/svc/predicate",
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("asks the proxy with nothing its CORS rule refuses: no key, no credentials, one header", async () => {
    const asked: { url: string; init: RequestInit }[] = []
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      asked.push({ url, init })
      return Promise.resolve(Response.json({ is_compliant: true }))
    })
    const verdict = await predicateScreener(ARMED, Network.MAINNET).screen(ADDRESS)
    expect({
      verdict,
      asked: asked.map(({ url, init }) => ({
        url,
        method: init.method,
        headers: Object.keys(init.headers ?? {}),
        mode: init.mode,
        credentials: init.credentials,
      })),
    }).toEqual({
      verdict: { compliant: true },
      asked: [
        {
          url: "https://wallet.example/svc/predicate/v2/attestation",
          method: "POST",
          headers: ["Content-Type"],
          mode: undefined,
          credentials: undefined,
        },
      ],
    })
  })

  it("passes every address where the build screens none", async () => {
    expect(await predicateScreener({}, Network.TESTNET).screen(ADDRESS)).toEqual({
      compliant: true,
    })
  })

  it.each([
    ["a mainnet build that screens no address", {}, /requires L1 address screening/],
    [
      "a proxy URL the page cannot reach",
      { ...ARMED, VITE_PREDICATE_BASE_URL: undefined },
      /absolute URL/,
    ],
  ])("refuses %s", (_case, settings, refusal) => {
    expect(() => predicateScreener(settings, Network.MAINNET)).toThrow(refusal)
  })
})

describe("resolving an ENS name", () => {
  it.each([
    [
      "the address it points to",
      ensWith(() => Promise.resolve(FOUND)),
      "ada.eth",
      { address: FOUND },
    ],
    [
      "null when it points nowhere",
      ensWith(() => Promise.resolve(null)),
      "ada.eth",
      { address: null },
    ],
    ["null on a network with no ENS", null, "ada.eth", { address: null }],
    ["invalid for a name ENS cannot read", null, "a_b.eth", { address: null, invalid: true }],
    ["invalid for text that is no name", null, "ada", { address: null, invalid: true }],
  ])("gives %s", async (_case, ens, name, answer) => {
    expect(await recipientsOf({ ens }).resolveEns({ name })).toEqual(answer)
  })

  it("answers only once the lookup does", async () => {
    let settle: ((address: string) => void) | undefined
    const recipients = recipientsOf({
      ens: ensWith(() => new Promise((resolve) => (settle = resolve))),
    })
    let answered = false
    const reply = recipients.resolveEns({ name: "ada.eth" }).then((answer) => {
      answered = true
      return answer
    })
    await vi.waitFor(() => expect(settle).toBeDefined())
    expect(answered).toBe(false)
    settle!(FOUND)
    expect(await reply).toEqual({ address: FOUND })
  })

  it("fails when the lookup fails", async () => {
    const failure = new Error("no RPC")
    const recipients = recipientsOf({ ens: ensWith(() => Promise.reject(failure)) })
    await expect(recipients.resolveEns({ name: "ada.eth" })).rejects.toBe(failure)
  })
})

describe("checking an address on Ethereum", () => {
  const l1 = (over: Partial<Record<keyof RecipientsDeps["l1"], () => Promise<unknown>>>) =>
    ({ ...unusedL1, ...over } as RecipientsDeps["l1"])

  it.each([
    [
      "its code, nonce and ETH, in wei as decimal text",
      l1({
        getCode: () => Promise.resolve("0x6080"),
        getTransactionCount: () => Promise.resolve(3),
        getBalance: () => Promise.resolve(2n ** 64n),
      }),
      { code: true, nonce: 3, balanceWei: (2n ** 64n).toString() },
    ],
    [
      "no fact a read did not answer",
      l1({ getBalance: () => Promise.reject(new Error("no RPC")) }),
      { code: false, nonce: 0 },
    ],
  ])("gives %s", async (_case, reads, facts) => {
    expect(
      await recipientsOf({ l1: reads }).checkAddress({ address: ADDRESS, chainId: 1 }),
    ).toEqual({ facts })
  })

  it("refuses a chain other than the L1", async () => {
    await expect(
      recipientsOf().checkAddress({ address: ADDRESS, chainId: BASE }),
    ).rejects.toMatchObject({ code: "invariant" })
  })
})
