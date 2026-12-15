import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { describe, expect, it, vi } from "vitest"
import { pocketArtifact, vaultArtifact } from "../artifacts/vaultArtifact.js"
import { createCardClient, currentCardOf } from "./client.js"
import { findVaults } from "./recovery.js"
import { openSession } from "./session.js"
import { testKycProvider } from "./kyc.js"
import type { CardOverview, CardProgramConfig, CardRecord } from "./types.js"
import { encodeRegistration, vaultConstantsOf, vaultHandleOf } from "./vault.js"

const addr = (n: bigint) => new AztecAddress(new Fr(n)).toString()
const config: CardProgramConfig = {
  token: addr(0x11n),
  registry: addr(0x22n),
  batcher: addr(0x33n),
  cosigner: "http://cosigner",
}
const MSK = new Fr(0x1234567890abcdefn)
const artifacts = { vault: vaultArtifact(), pocket: pocketArtifact() }
const ACCOUNT = AztecAddress.fromStringUnsafe(addr(0x99n))
const card = (over: Partial<CardRecord>): CardRecord => ({
  cardId: "c1",
  status: "active",
  last4: "4242",
  userLocked: false,
  providerLocked: false,
  systemLocked: false,
  vault: null,
  vaultPending: false,
  replacedBy: null,
  ...over,
})
const emptyOverview: CardOverview = { application: "approved", cards: [], vault: null }
const base = {
  config,
  artifacts,
  msk: MSK,
  account: ACCOUNT,
  sendToken: vi.fn() as never,
  now: () => 1700000000,
}
const session = vi.fn(async () => ({ userId: 1 }))

describe("card client", () => {
  it("picks the newest open card that no replacement took over", () => {
    expect(
      currentCardOf([
        card({ cardId: "a", status: "closed", replacedBy: "b" }),
        card({ cardId: "b" }),
      ])?.cardId,
    ).toBe("b")
    expect(currentCardOf([card({ cardId: "a", replacedBy: "b" })])).toBeUndefined()
  })

  it("binds the session once, then applies with the KYC proof", async () => {
    const apply = vi.fn(async () => ({ status: "approved" }))
    const client = createCardClient({
      ...base,
      api: { session, apply } as never,
      vaults: {} as never,
      kyc: testKycProvider(),
    })
    expect(await client.apply({ phone: "+4400", email: "a@b.c", country: "GB" })).toEqual({
      status: "approved",
    })
    await client.apply({ phone: "+4400", email: "a@b.c", country: "GB" })
    expect(apply).toHaveBeenCalledWith("test-kyc-proof")
    expect(session).toHaveBeenCalledTimes(1)
    expect(session).toHaveBeenCalledWith(ACCOUNT.toString())
  })

  it("deploys the Vault and Pocket, sets the Pocket, attaches the card and registers, with no owner secret", async () => {
    const registerVault = vi.fn(async () => ({ status: "pending" as const }))
    const calls: string[] = []
    const step = (name: string) => async () => {
      calls.push(name)
      return { txHash: "0x1" }
    }
    const client = createCardClient({
      ...base,
      api: { session, overview: async () => emptyOverview, registerVault } as never,
      vaults: {
        isDeployed: async () => false,
        isPocketDeployed: async () => false,
        hasPocket: async () => false,
        hasCard: async () => false,
        deploy: step("deploy"),
        deployPocket: step("deployPocket"),
        setPocket: step("setPocket"),
        addCard: step("addCard"),
      } as never,
    })
    const handle = await client.setupVault(card({ cardId: "card_1", status: "issuing" }))
    expect(calls).toEqual(["deploy", "deployPocket", "setPocket", "addCard"])
    const registration = registerVault.mock.calls[0]![0] as unknown as Record<string, string>
    expect(registration.vault).toBe(handle.address.toString())
    expect(registration.pocket).toBe(handle.pocket.address.toString())
    expect(registration.cardId).toBe("card_1")
    const keys = JSON.parse(registration.keys) as Record<string, unknown>
    expect(Object.keys(keys).sort()).toEqual(["pocket", "pocketKeys", "vault", "vaultKeys"])
    expect(registration.keys).toBe(await encodeRegistration(handle))
    expect(registration.keys).not.toContain(handle.secrets.ownerSecret.toString())
    expect(registration.keys).not.toContain(handle.secrets.secretKey.toString())
  })

  it("skips each setup step that the chain already shows", async () => {
    const deploy = vi.fn()
    const addCard = vi.fn()
    const client = createCardClient({
      ...base,
      api: { session, overview: async () => emptyOverview, registerVault: vi.fn(async () => ({})) } as never,
      vaults: {
        isDeployed: async () => true,
        isPocketDeployed: async () => true,
        hasPocket: async () => true,
        hasCard: async () => true,
        deploy,
        deployPocket: deploy,
        setPocket: deploy,
        addCard,
      } as never,
    })
    await client.setupVault(card({ cardId: "card_1" }))
    expect(deploy).not.toHaveBeenCalled()
    expect(addCard).not.toHaveBeenCalled()
  })

  it("funds the Vault in base units and withdraws to the account with the co-signed grant", async () => {
    const sendToken = vi.fn(async () => ({ txHash: "0x2" }))
    const withdrawVault = vi.fn(async () => ({ txHash: "0x3" }))
    const cosign = vi.fn(async () => ({
      vault: "0x1",
      to: ACCOUNT.toString(),
      amount: "500",
      nonce: "0x07",
      expiry: 1700000600,
      signature: ["0x1", "0x2", "0x3", "0x4"],
    }))
    const client = createCardClient({
      ...base,
      sendToken,
      api: { session, overview: async () => emptyOverview, cosign } as never,
      vaults: { withdraw: withdrawVault } as never,
    })
    const vault = await vaultHandleOf(artifacts, vaultConstantsOf(config), MSK, 0)
    await client.fund(2500n)
    expect(sendToken).toHaveBeenCalledWith(vault.address, 25n * 10n ** 18n, undefined)
    await client.withdraw(500n)
    expect(cosign).toHaveBeenCalledWith("500", ACCOUNT.toString())
    expect(withdrawVault).toHaveBeenCalledOnce()
  })

  it("refuses to send a withdrawal grant that already expired", async () => {
    const client = createCardClient({
      ...base,
      api: {
        session,
        overview: async () => emptyOverview,
        cosign: async () => ({
          vault: "0x1",
          to: ACCOUNT.toString(),
          amount: "1",
          nonce: "0x1",
          expiry: 1699999999,
          signature: ["0x1", "0x2", "0x3", "0x4"],
        }),
      } as never,
      vaults: { withdraw: vi.fn() } as never,
    })
    await expect(client.withdraw(100n)).rejects.toThrow(/expired/)
  })

  it("makes the independent withdrawal calls with no co-signer or provider call", async () => {
    const requestExit = vi.fn(async () => ({ txHash: "0x4" }))
    const completeExit = vi.fn(async () => ({ txHash: "0x5" }))
    const closeExit = vi.fn(async () => ({ txHash: "0x6" }))
    const client = createCardClient({
      ...base,
      api: { session, overview: async () => emptyOverview } as never,
      vaults: { requestExit, completeExit, closeExit } as never,
    })
    await client.requestExit(1000n)
    await client.completeExit(1000n)
    await client.closeExit()
    expect(requestExit).toHaveBeenCalledOnce()
    expect(completeExit).toHaveBeenCalledOnce()
    expect(closeExit).toHaveBeenCalledOnce()
  })

  it("adds the replacement card to the same Vault", async () => {
    const overview: CardOverview = {
      application: "approved",
      vault: null,
      cards: [
        { provider_card_id: "old", status: "closed", user_locked: false, system_locked: false, provider_locked: false, vault_id: "1", pending_vault_id: null },
        { provider_card_id: "new", status: "active", user_locked: false, system_locked: false, provider_locked: false, vault_id: null, pending_vault_id: "1" },
      ],
    }
    const addCard = vi.fn(async () => ({ txHash: "0x7" }))
    const client = createCardClient({
      ...base,
      api: { session, replace: async () => ({ cardId: "new" }), overview: async () => overview } as never,
      vaults: { hasCard: async () => false, addCard } as never,
    })
    expect((await client.replace())?.cardId).toBe("new")
    expect(addCard).toHaveBeenCalledWith(expect.anything(), "new", undefined)
  })

  it("has no card number route yet", async () => {
    const client = createCardClient({ ...base, api: {} as never, vaults: {} as never })
    await expect(client.reveal("c1")).rejects.toMatchObject({ code: "unsupported" })
  })
})

describe("recovery scan", () => {
  it("stops after the gap and returns each deployed or funded Vault", async () => {
    const constants = vaultConstantsOf(config)
    const second = await vaultHandleOf(artifacts, constants, MSK, 2)
    const probed: number[] = []
    const found = await findVaults(
      {
        artifacts,
        constants,
        probe: async (handle) => {
          probed.push(handle.index)
          return handle.index === 2
            ? { deployed: true, balance: 7n }
            : { deployed: false, balance: 0n }
        },
      },
      MSK,
      { gap: 3 },
    )
    expect(found.map((f) => f.handle.address.toString())).toEqual([second.address.toString()])
    expect(probed).toEqual([0, 1, 2, 3, 4, 5])
  })
})

describe("card number session", () => {
  it("decrypts the provider's AES-GCM answer with the session key", async () => {
    const session = await openSession()
    const raw = Uint8Array.from(atob(session.sessionKey), (c) => c.charCodeAt(0))
    const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"])
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const enc = async (text: string) =>
      btoa(
        String.fromCharCode(
          ...new Uint8Array(
            await crypto.subtle.encrypt(
              { name: "AES-GCM", iv },
              key,
              new TextEncoder().encode(text),
            ),
          ),
        ),
      )
    const secrets = await session.open({
      encryptedPan: await enc("4111111111111111"),
      encryptedCvc: await enc("123"),
      iv: btoa(String.fromCharCode(...iv)),
      expiry: "12/29",
    })
    expect(secrets).toEqual({ pan: "4111111111111111", cvc: "123", expiry: "12/29" })
  })
})
