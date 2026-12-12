// @vitest-environment node
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import {
  constants,
  generateKeyPairSync,
  privateDecrypt,
  createCipheriv,
  randomBytes,
} from "node:crypto"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  applicationMessage,
  cardMessage,
  deriveRecoverySecretKey,
  deriveVaultSecretKey,
  k1KeyHash,
  k1PublicKey,
  k1PublicKeyHex,
  recoveryMessage,
  sessionMessage,
  signK1,
  verifyK1,
  withdrawMessage,
  type CardVault,
  type CardVaultService,
  type K1PublicKey,
} from "@obsidion/sdk"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  CardApiClient,
  CardClient,
  CardServiceError,
  CosignerClient,
  canonicalApplication,
  decryptCardDetails,
  deployFundAndOpenSession,
  makeCardDetailsRequest,
  parsePublicKey,
} from "../../src/card"

const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 })
const spki = (rsa.publicKey.export({ type: "spki", format: "der" }) as Buffer).toString("base64")
const wireSig = (s: ReturnType<typeof signK1>) => ({
  r_hi: s.r_hi.toString(),
  r_lo: s.r_lo.toString(),
  s_hi: s.s_hi.toString(),
  s_lo: s.s_lo.toString(),
})
const fromWire = (s: Record<"r_hi" | "r_lo" | "s_hi" | "s_lo", string>) => ({
  r_hi: BigInt(s.r_hi),
  r_lo: BigInt(s.r_lo),
  s_hi: BigInt(s.s_hi),
  s_lo: BigInt(s.s_lo),
})

const COSIGNER_SK = 0xabcdef123456n
const cosignerKey = k1PublicKey(COSIGNER_SK)
const msk = new Fr(0x5eed5eed5eedn)
const TOKEN = "session-token-1"

/** A fake Card API and Co-signer that check what the wallet sends, with the same hashes the services use. */
interface Seen {
  vaultKey?: Buffer
  sessionSignatureOk?: boolean
  applicationSignatureOk?: boolean
  detailsKeyLength?: number
  unauthorized: number
  requests: string[]
}

function startFakeServices(vault: CardVault, seen: Seen): Promise<{ server: Server; url: string }> {
  const aes = { key: undefined as Buffer | undefined }
  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" })
      res.end(JSON.stringify(value))
    }
    const path = req.url ?? ""
    seen.requests.push(`${req.method} ${path}`)
    const open = path === "/session/challenge" || path === "/session"
    if (!open && req.headers.authorization !== `Bearer ${TOKEN}`) {
      seen.unauthorized++
      return send(401, { error: { code: "invalid_session", message: "No session" } })
    }
    if (path === "/session/challenge") return send(200, { challenge: new Fr(777).toString() })
    if (path === "/session") {
      const message = await sessionMessage({
        challenge: Fr.fromHexString(body.challenge),
        vault: Fr.fromHexString(body.vault),
      })
      const key = parsePublicKey(body.recoveryPublicKey)
      seen.sessionSignatureOk = verifyK1(key, fromWire(body.signature), message)
      seen.vaultKey = privateDecrypt(
        { key: rsa.privateKey, oaepHash: "sha256", padding: constants.RSA_PKCS1_OAEP_PADDING },
        Buffer.from(body.encryptedVaultKey, "base64"),
      )
      return send(200, { token: TOKEN, expiresAt: 2_000_000_000 })
    }
    if (path === "/applications") {
      const hash = Fr.fromHexString(body.applicationHash)
      seen.applicationSignatureOk = verifyK1(
        vault.recovery.publicKey,
        fromWire(body.signature),
        await applicationMessage(hash),
      )
      return send(200, { status: "pending", updatedAt: 1 })
    }
    if (path === "/cards/issue") {
      return send(200, {
        cardId: "card_1",
        cardHash: new Fr(4242).toString(),
        status: "active",
        userLocked: false,
        last4: "4242",
        registered: false,
        createdAt: 1,
      })
    }
    if (path === "/cards/add") {
      const at = 1_760_000_000n
      const expiry = at + 600n
      const sig = signK1(
        COSIGNER_SK,
        await cardMessage("add", {
          vault: Fr.fromHexString(body.vault),
          cardHash: new Fr(4242),
          at,
          expiry,
        }),
      )
      return send(200, {
        at: Number(at),
        expiry: Number(expiry),
        signerPublicKey: k1PublicKeyHex(cosignerKey),
        signature: wireSig(sig),
      })
    }
    if (path === "/withdrawals") {
      const at = 1_760_000_000
      const expiry = at + 600
      const nonce = new Fr(99)
      const sig = signK1(
        COSIGNER_SK,
        await withdrawMessage({
          vault: Fr.fromHexString(body.vault),
          controller: new Fr(5),
          amount: BigInt(body.amount),
          nonce,
          expiry: BigInt(expiry),
        }),
      )
      return send(200, {
        nonce: nonce.toString(),
        at,
        expiry,
        signerPublicKey: k1PublicKeyHex(cosignerKey),
        signature: wireSig(sig),
      })
    }
    if (path === "/cards/details-key") return send(200, { publicKey: spki })
    if (path === "/cards/card_1/details") {
      const raw = privateDecrypt(
        { key: rsa.privateKey, oaepHash: "sha256", padding: constants.RSA_PKCS1_OAEP_PADDING },
        Buffer.from(body.encryptedKey, "base64"),
      )
      seen.detailsKeyLength = raw.length
      aes.key = raw
      const seal = (text: string) => {
        const iv = randomBytes(12)
        const cipher = createCipheriv("aes-128-gcm", raw, iv)
        const data = Buffer.concat([
          cipher.update(text, "utf8"),
          cipher.final(),
          cipher.getAuthTag(),
        ])
        return { iv: iv.toString("base64"), data: data.toString("base64") }
      }
      return send(200, {
        encryptedPan: seal("4111111111114242"),
        encryptedCvc: seal("123"),
        expiryMonth: 8,
        expiryYear: 2030,
        name: "A Person",
      })
    }
    if (path === "/vault")
      return send(503, { error: { code: "stale_vault", message: "The Vault view is old" } })
    send(404, { error: { code: "not_found", message: path } })
  }
  return new Promise((resolve) => {
    const server = createServer((req, res) => void handler(req, res))
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }),
    )
  })
}

async function fakeVault(): Promise<CardVault> {
  const secret = await deriveRecoverySecretKey(msk)
  const publicKey = k1PublicKey(secret)
  return {
    index: 0,
    address: await AztecAddress.random(),
    secretKey: await deriveVaultSecretKey(msk, 0),
    recovery: { secretKey: secret, publicKey, keyHash: await k1KeyHash(publicKey) },
  } as unknown as CardVault
}

describe("Card System clients against fake services", () => {
  let server: Server
  let url: string
  let vault: CardVault
  const seen: Seen = { unauthorized: 0, requests: [] }
  const calls: { method: string; args: unknown[] }[] = []

  const vaults = {
    discover: async () => [],
    derive: async () => vault,
    deploy: async () => ({ txHash: "0xdeploy" }),
    deposit: async (_v: CardVault, amount: bigint) => {
      calls.push({ method: "deposit", args: [amount] })
      return { txHash: "0xfund" }
    },
    addCard: async (
      _v: CardVault,
      cardHash: Fr,
      cosig: {
        publicKey: K1PublicKey
        at: bigint
        expiry: bigint
        signature: ReturnType<typeof signK1>
      },
    ) => {
      calls.push({ method: "addCard", args: [cardHash, cosig] })
      return { txHash: "0xadd" }
    },
    withdraw: async (_v: CardVault, amount: bigint, cosig: unknown) => {
      calls.push({ method: "withdraw", args: [amount, cosig] })
      return { txHash: "0xwithdraw" }
    },
  } as unknown as CardVaultService

  const makeClient = () =>
    new CardClient({
      config: { apiUrl: url, cosignerUrl: url, vaultManagerKey: spki },
      msk,
      account: new AztecAddress(new Fr(5n)),
      vaults,
      now: () => 1_760_000_000,
      kyc: { collect: async () => ({ encryptedKyc: "ciphertext", kycProof: "" }) },
    })

  beforeAll(async () => {
    vault = await fakeVault()
    ;({ server, url } = await startFakeServices(vault, seen))
  })
  afterAll(() => new Promise<void>((done) => server.close(() => done())))

  it("refuses a call with no session and shows the service's code", async () => {
    // Fails if the client sends a request without the token, or hides the service's error code.
    const api = new CardApiClient({ baseUrl: url })
    await expect(api.cards()).rejects.toMatchObject({
      name: "CardServiceError",
      status: 401,
      code: "invalid_session",
    })
    expect(seen.unauthorized).toBeGreaterThan(0)
  })

  it("shows an unreachable service as an error, not as empty data", async () => {
    const api = new CardApiClient({ baseUrl: "http://127.0.0.1:1" })
    const error = await api.cards().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CardServiceError)
    expect((error as CardServiceError).code).toBe("unreachable")
  })

  it("opens a session with a recovery-key signature and the Vault key encrypted to the service", async () => {
    // Fails if the session message changes, or if the Vault key leaves the device in clear.
    const client = makeClient()
    await client.openSession(vault)
    expect(client.hasSession).toBe(true)
    expect(seen.sessionSignatureOk).toBe(true)
    expect(Buffer.from(seen.vaultKey!).toString("hex")).toBe(
      vault.secretKey.toBuffer().toString("hex"),
    )
  })

  it("signs the application hash with the recovery key", async () => {
    const client = makeClient()
    await client.openSession(vault)
    const view = await client.apply(vault, 1_760_000_000)
    expect(view.status).toBe("pending")
    expect(seen.applicationSignatureOk).toBe(true)
    expect(
      canonicalApplication({
        encryptedKyc: "a",
        kycProof: "b",
        termsAcceptedAt: 1,
        device: { userAgent: "u", language: "l" },
      }),
    ).toBe('["a","b",1,"u","l"]')
  })

  it("adds the issued card with a co-signature the Vault would accept", async () => {
    // Fails if the wallet passes the co-signer's window or key to `add_card` wrongly.
    calls.length = 0
    const client = makeClient()
    await client.openSession(vault)
    const card = await client.issueAndAddCard(vault)
    expect(card.cardId).toBe("card_1")
    const call = calls.find((c) => c.method === "addCard")!
    const cosig = call.args[1] as {
      publicKey: K1PublicKey
      at: bigint
      expiry: bigint
      signature: ReturnType<typeof signK1>
    }
    const message = await cardMessage("add", {
      vault: vault.address.toField(),
      cardHash: new Fr(4242),
      at: cosig.at,
      expiry: cosig.expiry,
    })
    expect(verifyK1(cosig.publicKey, cosig.signature, message)).toBe(true)
  })

  it("asks the Co-signer before a fast withdrawal and passes its nonce on", async () => {
    calls.length = 0
    const client = makeClient()
    await client.openSession(vault)
    await client.withdraw(vault, 5_000n)
    const call = calls.find((c) => c.method === "withdraw")!
    expect(call.args[0]).toBe(5_000n)
    expect((call.args[1] as { nonce: Fr }).nonce.toBigInt()).toBe(99n)
  })

  it("reveals card details without the Card API seeing the key or the plaintext", async () => {
    // Fails if the AES key is sent in clear, or if decryption does not use the key made on the device.
    const client = makeClient()
    await client.openSession(vault)
    const details = await client.revealDetails("card_1")
    expect(details).toEqual({
      number: "4111111111114242",
      cvc: "123",
      expiryMonth: 8,
      expiryYear: 2030,
      name: "A Person",
    })
    expect(seen.detailsKeyLength).toBe(16)
  })

  it("rejects card details that a wrong key encrypted", async () => {
    const { key } = await makeCardDetailsRequest(spki)
    const iv = randomBytes(12)
    const other = createCipheriv("aes-128-gcm", randomBytes(16), iv)
    const data = Buffer.concat([other.update("4111", "utf8"), other.final(), other.getAuthTag()])
    const value = { iv: iv.toString("base64"), data: data.toString("base64") }
    await expect(
      decryptCardDetails(
        { encryptedPan: value, encryptedCvc: value, expiryMonth: 1, expiryYear: 2030, name: "x" },
        key,
      ),
    ).rejects.toThrow()
  })

  it("drives deploy, fund and session in order through the client", async () => {
    // The script path of the end-to-end run: fails if the session opens before the Vault is funded.
    const order: string[] = []
    const scripted = {
      ...vaults,
      derive: async () => vault,
      deploy: async () => {
        order.push("deploy")
        return { txHash: "0xdeploy" }
      },
      deposit: async (_v: CardVault, amount: bigint) => {
        order.push(`fund ${amount}`)
        return { txHash: "0xfund" }
      },
    } as unknown as CardVaultService
    const client = new CardClient({
      config: { apiUrl: url, cosignerUrl: url, vaultManagerKey: spki },
      msk,
      account: new AztecAddress(new Fr(5n)),
      vaults: scripted,
      now: () => 1_760_000_000,
      kyc: { collect: async () => ({ encryptedKyc: "", kycProof: "" }) },
    })
    const result = await deployFundAndOpenSession(client, { amount: 1_000n })
    expect(order).toEqual(["deploy", "fund 1000"])
    expect(result).toMatchObject({ deployTxHash: "0xdeploy", fundTxHash: "0xfund" })
    expect(client.hasSession).toBe(true)
  })

  it("shows a service refusal on balances with its reason", async () => {
    const client = makeClient()
    await client.openSession(vault)
    await expect(client.balances()).rejects.toMatchObject({ code: "stale_vault", status: 503 })
  })

  it("keeps the recovery signature message distinct from the session message", async () => {
    const a = await recoveryMessage({ vault: new Fr(1), newController: new Fr(2), expiry: 3n })
    const b = await sessionMessage({ challenge: new Fr(2), vault: new Fr(1) })
    expect(a.equals(b)).toBe(false)
  })

  it("uses the cosigner client routes", async () => {
    const cosigner = new CosignerClient({ baseUrl: url, token: () => TOKEN })
    const sig = await cosigner.addCard({ vault: new Fr(1).toString(), cardId: "card_1" })
    expect(sig.signerPublicKey).toBe(k1PublicKeyHex(cosignerKey))
  })
})
