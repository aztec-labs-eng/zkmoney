// @vitest-environment node
/**
 * The wallet's card client against the Card System's real Card API and Vault API code, with fake
 * Rain and a Postgres database, all in this process. It checks what the mocked-fetch tests cannot:
 * the session signature the wallet makes passes the Card API's Schnorr check, and each request
 * shape and answer matches the services' routes.
 *
 * Runs only when `CARD_SERVICES_DIR` names the services checkout (the Card System's
 * `c4-signer-1-svc` worktree) and its test Postgres listens on :23432:
 *
 *   CARD_SERVICES_DIR=/data/worktrees/zkmoney-card/c4-signer-1-svc pnpm exec vitest run test/card/cardClient.stack.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { cardRefusal, CardClient } from "../../src/card/cardClient"
import {
  cardCommitment,
  cardRequestId,
  publicKeyOf,
  sessionKey,
  signSessionChallenge,
} from "../../../sdk/src/card/cardKeys"
import { vaultOfAccount } from "../../../sdk/src/card/vaultInstance"

const dir = process.env.CARD_SERVICES_DIR
const services = (path: string) => `${dir}/packages/services/${path}`

type Closeable = { close(): Promise<void> | void }

describe.skipIf(!dir)("CardClient against the Card System services", () => {
  const msk = Fr.random()
  let client: CardClient
  let admin: { query(sql: string, args?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> }
  const closers: Closeable[] = []
  const managerKey = "ab".repeat(32)

  beforeAll(async () => {
    const helpers = await import(/* @vite-ignore */ services("test/helpers.ts"))
    const { CardApi } = await import(/* @vite-ignore */ services("src/card-api/server.ts"))
    const { VaultApi } = await import(/* @vite-ignore */ services("src/vault-api/server.ts"))
    const { RainAdapter } = await import(/* @vite-ignore */ services("src/adapters/rain.ts"))
    const { FakeRain } = await import(/* @vite-ignore */ `${dir}/packages/fake-rain/src/fake_rain.ts`)
    const t = await helpers.createTestDb()
    closers.push({ close: () => t.close() })
    admin = t.admin
    const rain = new FakeRain({ webhookSecret: "s", apiKey: "write-key" })
    const rainPort = await rain.start()
    closers.push({ close: () => rain.stop() })
    const cardApi = new CardApi({
      db: t.as("card_api"),
      provider: new RainAdapter({ baseUrl: `http://127.0.0.1:${rainPort}`, apiKey: "write-key" }),
      providerName: "rain",
      shardCount: 1,
      programCeilingCents: 1_000_000,
      unregisteredCardDays: 30,
      sessionTtlMs: 3_600_000,
      blockedCountries: [],
      blockedRegions: [],
      vaultManagerPublicKey: managerKey,
      requireGeoHeader: false,
    })
    const cardServer = cardApi.server()
    const cardPort = await helpers.listenInRange(cardServer)
    closers.push({ close: () => new Promise<void>((done) => cardServer.close(() => done())) })
    const vaultApi = new VaultApi({
      db: t.as("vault_api"),
      authorizer: {
        // Echoes a co-signature for a small amount, and refuses a large one as the Authorizer does.
        cosign: async ({ vault, amountUnits }: { vault: string; amountUnits: string }) =>
          BigInt(amountUnits) > 10n ** 20n
            ? { ok: false, status: 409, body: { error: "INSUFFICIENT_FUNDS", availableUnits: "7" } }
            : {
                ok: true,
                body: {
                  vault,
                  amountUnits,
                  expiry: 2_000_000_000,
                  nonce: "9",
                  signature: { s: "00".repeat(32), e: "11".repeat(32) },
                  signerPublicKey: { x: "1", y: "2" },
                },
              },
      },
    })
    const vaultServer = vaultApi.server()
    const vaultPort = await helpers.listenInRange(vaultServer)
    closers.push({ close: () => new Promise<void>((done) => vaultServer.close(() => done())) })

    const key = await sessionKey(msk)
    const pub = await publicKeyOf(key)
    client = new CardClient({
      cardApiUrl: `http://127.0.0.1:${cardPort}`,
      vaultApiUrl: `http://127.0.0.1:${vaultPort}`,
      signer: {
        publicKey: { x: pub.x.toString(), y: pub.y.toString() },
        signChallenge: (nonce) => signSessionChallenge(key, nonce),
      },
    })
  }, 120_000)

  afterAll(async () => {
    for (const closer of closers.reverse()) await closer.close()
  })

  it("serves the Vault Manager's key before any session", async () => {
    expect(await client.config()).toEqual({ vaultManagerPublicKey: managerKey })
  })

  it("opens a session with the MSK-derived key, and runs the application to a registered card", async () => {
    await expect(client.application()).rejects.toMatchObject({ code: "cardService.refused" })
    expect(cardRefusal(await client.application().catch((e: unknown) => e))?.status).toBe(404)

    expect((await client.apply({ firstName: "A", lastName: "B" })).status).toBe("approved")
    expect((await client.application()).status).toBe("approved")

    const requestId = await cardRequestId(msk, 0, 0)
    const { cardId } = await client.issueCard(requestId)
    // The same request id finds the same card: a retry after a reload makes no second one.
    expect((await client.issueCard(requestId)).cardId).toBe(cardId)

    const cards = await client.cards()
    expect(cards.map((c) => c.card_id)).toEqual([cardId])
    expect(cards[0]?.registration).toBeNull()

    expect((await client.lock(cardId)).locked).toBe(true)
    expect((await client.cards())[0]?.locked).toBe(true)
    expect((await client.unlock(cardId)).locked).toBe(false)

    const vault = await vaultOfAccount(msk, 0)
    const address = vault.instance.address.toString()
    const body = {
      vault: address,
      controller: `0x${"1".repeat(64)}`,
      salt: vault.salt.toBigInt().toString(),
      keysCiphertext: "box",
    }
    expect((await client.register(cardId, body)).status).toBe("pending")
    expect(await client.registration(cardId)).toMatchObject({ status: "pending", vault: address })
    expect(await client.vaults()).toEqual([address])

    // A card keeps its first Vault: the refusal carries the services' error name.
    const other = await client
      .register(cardId, { ...body, vault: `0x${"2".repeat(64)}` })
      .catch((e: unknown) => e)
    expect(cardRefusal(other)).toMatchObject({ status: 409, error: "card_has_vault" })

    // The Vault Manager's work, done here by hand: the card is registered and the Vault is read.
    const commitment = (await cardCommitment(cardId, vault.salt)).toString()
    await admin.query("UPDATE card_registrations SET status = 'registered', commitment = $2 WHERE card_id = $1", [
      cardId,
      commitment,
    ])
    await admin.query(
      `INSERT INTO vault_view (vault, final_deposits, total_deposits, credit, caps, cards, independent_withdrawal, day_spend)
       VALUES ($1, $2, $2, 0, '[]', '[]', NULL, '{}')`,
      [address, (50n * 10n ** 18n).toString()],
    )
    expect((await client.cards())[0]?.registration).toBe("registered")

    const figures = await client.vault(address)
    expect(figures.depositedUnits).toBe((50n * 10n ** 18n).toString())
    expect(figures.availableToWithdrawUnits).toBe((50n * 10n ** 18n).toString())
    expect(await client.history(address)).toEqual({ approvals: [], vaultTxs: [], shortfalls: [] })

    const cosign = await client.withdraw(address, 5n * 10n ** 18n)
    expect(cosign.amountUnits).toBe((5n * 10n ** 18n).toString())
    const refused = await client.withdraw(address, 10n ** 21n).catch((e: unknown) => e)
    expect(cardRefusal(refused)).toMatchObject({ status: 409, error: "INSUFFICIENT_FUNDS", availableUnits: "7" })
  }, 60_000)

  it("refuses a Vault that is not the account's", async () => {
    const stranger = `0x${"3".repeat(64)}`
    expect(cardRefusal(await client.vault(stranger).catch((e: unknown) => e))?.status).toBe(404)
  })
})
