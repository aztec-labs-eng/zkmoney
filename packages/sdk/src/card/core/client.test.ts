import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { describe, expect, it, vi } from "vitest"
import { vaultArtifact } from "../artifacts/vaultArtifact.js"
import { createCardClient, currentCardOf } from "./client.js"
import { findVaults } from "./recovery.js"
import { openSession } from "./session.js"
import { testKycProvider } from "./kyc.js"
import type { CardProgramConfig, CardRecord } from "./types.js"
import { vaultConstantsOf, vaultHandleOf } from "./vault.js"

const addr = (n: bigint) => new AztecAddress(new Fr(n)).toString()
const config: CardProgramConfig = {
  chainId: 31337,
  rollupVersion: 1,
  token: addr(0x11n),
  registry: addr(0x22n),
  batcher: addr(0x33n),
  settlerAccount: addr(0x44n),
  vaultParams: { rateCap: "1000", maxTransfer: "500", exitDelay: "90000", requestWindow: "3600" },
  userChangeDelay: 86400,
  provider: "rain",
}
const MSK = new Fr(0x1234567890abcdefn)
const card = (over: Partial<CardRecord>): CardRecord => ({
  cardId: "c1",
  status: "active",
  last4: "4242",
  userLocked: false,
  providerLocked: false,
  systemLocked: false,
  vault: null,
  replacedBy: null,
  ...over,
})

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

  it("applies with the KYC proof, the contact fields and the disclosure time", async () => {
    const apply = vi.fn(async () => ({ status: "pending" as const, applicationId: "app1" }))
    const client = createCardClient({
      api: { apply } as never,
      vaults: {} as never,
      config,
      vaultArtifact: vaultArtifact(),
      msk: MSK,
      account: AztecAddress.fromStringUnsafe(addr(0x99n)),
      sendToken: vi.fn() as never,
      kyc: testKycProvider(),
      now: () => 1700000000,
    })
    const answer = await client.apply({ phone: "+4400", email: "a@b.c", country: "GB" })
    expect(answer.status).toBe("pending")
    expect(apply).toHaveBeenCalledWith(
      expect.objectContaining({
        phone: "+4400",
        email: "a@b.c",
        country: "GB",
        disclosuresAcceptedAt: "2023-11-14T22:13:20.000Z",
      }),
    )
  })

  it("deploys, records the card and registers the Vault with no owner secret in the request", async () => {
    const registerVault = vi.fn(async () => ({ vault: "", registered: true as const }))
    const addCard = vi.fn(async () => ({ txHash: "0x1" }))
    const deploy = vi.fn(async () => undefined)
    const client = createCardClient({
      api: { cards: async () => [], registerVault } as never,
      vaults: { isDeployed: async () => false, deploy, addCard } as never,
      config,
      vaultArtifact: vaultArtifact(),
      msk: MSK,
      account: AztecAddress.fromStringUnsafe(addr(0x99n)),
      sendToken: vi.fn() as never,
      now: () => 1700000000,
    })
    const handle = await client.setupVault(card({ cardId: "card_1", status: "issuing" }))
    expect(deploy).toHaveBeenCalledOnce()
    expect(addCard).toHaveBeenCalledOnce()
    const registration = registerVault.mock.calls[0]![0] as unknown as Record<string, unknown>
    expect(registration.vault).toBe(handle.address.toString())
    expect(JSON.stringify(registration)).not.toContain(handle.secrets.ownerSecret.toString())
    // A second run makes the same card salt, so a resumed setup makes the same commitment.
    await client.setupVault(card({ cardId: "card_1", status: "issuing" }))
    expect(registerVault.mock.calls[1]![0]).toMatchObject({ cardSalt: registration.cardSalt })
  })

  it("funds the Vault in base units and withdraws to the account with the co-signed grant", async () => {
    const sendToken = vi.fn(async () => ({ txHash: "0x2" }))
    const withdrawVault = vi.fn(async () => ({ txHash: "0x3" }))
    const withdrawal = vi.fn(async () => ({
      amountBaseUnits: "5000000000000000000",
      to: addr(0x99n),
      nonce: "0x07",
      expiry: 1700000600,
      signature: ["0x1", "0x2", "0x3", "0x4"],
    }))
    const client = createCardClient({
      api: { cards: async () => [], withdrawal } as never,
      vaults: { withdraw: withdrawVault } as never,
      config,
      vaultArtifact: vaultArtifact(),
      msk: MSK,
      account: AztecAddress.fromStringUnsafe(addr(0x99n)),
      sendToken,
      now: () => 1700000000,
    })
    const vault = await vaultHandleOf(vaultArtifact(), vaultConstantsOf(config), MSK, 0)
    await client.fund(2500n)
    expect(sendToken).toHaveBeenCalledWith(vault.address, 25n * 10n ** 18n, undefined)
    await client.withdraw(500n)
    expect(withdrawal).toHaveBeenCalledWith(vault.address.toString(), "500", addr(0x99n))
    expect(withdrawVault).toHaveBeenCalledOnce()
  })

  it("refuses to send a withdrawal grant that already expired", async () => {
    const client = createCardClient({
      api: {
        cards: async () => [],
        withdrawal: async () => ({
          amountBaseUnits: "1",
          to: addr(0x99n),
          nonce: "0x1",
          expiry: 1699999999,
          signature: ["0x1", "0x2", "0x3", "0x4"],
        }),
      } as never,
      vaults: { withdraw: vi.fn() } as never,
      config,
      vaultArtifact: vaultArtifact(),
      msk: MSK,
      account: AztecAddress.fromStringUnsafe(addr(0x99n)),
      sendToken: vi.fn() as never,
      now: () => 1700000000,
    })
    await expect(client.withdraw(100n)).rejects.toThrow(/expired/)
  })

  it("makes the independent withdrawal calls with no Card System call", async () => {
    const requestExit = vi.fn(async () => ({ txHash: "0x4" }))
    const completeExit = vi.fn(async () => ({ txHash: "0x5" }))
    const api = new Proxy(
      { cards: async () => [] },
      {
        get: (target, key) => {
          if (key in target) return (target as never)[key]
          throw new Error(`Card System call ${String(key)}`)
        },
      },
    )
    const client = createCardClient({
      api: api as never,
      vaults: { requestExit, completeExit } as never,
      config,
      vaultArtifact: vaultArtifact(),
      msk: MSK,
      account: AztecAddress.fromStringUnsafe(addr(0x99n)),
      sendToken: vi.fn() as never,
      now: () => 1700000000,
    })
    await client.requestExit(1000n)
    await client.completeExit(1000n)
    expect(requestExit).toHaveBeenCalledOnce()
    expect(completeExit).toHaveBeenCalledOnce()
  })
})

describe("recovery scan", () => {
  it("stops after the gap and returns each deployed or funded Vault", async () => {
    const constants = vaultConstantsOf(config)
    const artifact = vaultArtifact()
    const second = await vaultHandleOf(artifact, constants, MSK, 2)
    const probed: number[] = []
    const found = await findVaults(
      {
        artifact,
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
