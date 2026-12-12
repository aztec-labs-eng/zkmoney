// @vitest-environment node
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import {
  constants,
  createCipheriv,
  generateKeyPairSync,
  privateDecrypt,
  randomBytes,
} from "node:crypto"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { SerializableContractInstance } from "@aztec-labs/stdlib/contract"
import {
  applicationHash,
  applicationMessage,
  cardMessage,
  deriveRecoverySecretKey,
  deriveVaultSecretKey,
  k1KeyHash,
  k1PublicKey,
  k1PublicKeyUncompressedHex,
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
  decryptCardDetails,
  deployFundAndOpenSession,
  makeCardDetailsRequest,
  parsePublicKey,
} from "../../src/card"

const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 })
const spkiDer = rsa.publicKey.export({ type: "spki", format: "der" }) as Buffer
const pem = rsa.publicKey.export({ type: "spki", format: "pem" }) as string
const spki = spkiDer.toString("base64")
const wireSig = (s: ReturnType<typeof signK1>) => ({
  r_hi: s.r_hi.toString(),
  r_lo: s.r_lo.toString(),
  s_hi: s.s_hi.toString(),
  s_lo: s.s_lo.toString(),
})
const fromCompact = (hex: string) => {
  const n = (h: string) => BigInt(`0x${h}`)
  const r = n(hex.slice(0, 64))
  const s = n(hex.slice(64))
  const m = (1n << 128n) - 1n
  return { r_hi: r >> 128n, r_lo: r & m, s_hi: s >> 128n, s_lo: s & m }
}

const COSIGNER_SK = 0xabcdef123456n
const cosignerKey = k1PublicKey(COSIGNER_SK)
const msk = new Fr(0x5eed5eed5eedn)
const TOKEN = "session-token-1"
const ACCOUNT = new AztecAddress(new Fr(5n))

/** What the fake services saw. */
interface Seen {
  keysBlob?: Buffer
  sessionSignatureOk?: boolean
  registration?: Record<string, unknown>
  applicationSignatureOk?: boolean
  application?: unknown
  detailsKeyLength?: number
  unauthorized: number
  requests: string[]
}

/** A fake Card API and Co-signer: the routes, the bodies and the errors of `packages/card-api` and `packages/cosigner`. */
function startFakeServices(vault: CardVault, seen: Seen): Promise<{ server: Server; url: string }> {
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
      return send(401, { error: "A valid session is required.", code: "no_session" })
    }
    if (path === "/session/challenge") return send(200, { challenge: "nonce.1760000300000.tag" })
    if (path === "/session") {
      const message = await sessionMessage(body.challenge, body.vault)
      const pub = parsePublicKey(body.publicKey)
      seen.sessionSignatureOk =
        body.signature.length === 128 && verifyK1(pub, fromCompact(body.signature), message)
      seen.registration = body.vault
      seen.keysBlob = privateDecrypt(
        { key: rsa.privateKey, oaepHash: "sha256", padding: constants.RSA_PKCS1_OAEP_PADDING },
        Buffer.from(body.vault.encryptedKeys, "base64"),
      )
      return send(200, { session: TOKEN, userId: "0xuser" })
    }
    if (path === "/applications/me") {
      return send(404, { error: "No application.", code: "no_application" })
    }
    if (path === "/applications") {
      const hash = applicationHash(body.application)
      seen.application = body.application
      seen.applicationSignatureOk = verifyK1(
        vault.recovery.publicKey,
        fromCompact(body.signature),
        await applicationMessage(hash),
      )
      return send(200, {
        status: "pending",
        providerStatus: null,
        applicationHash: hash.toString(),
        acceptedTermsAt: 1,
        updatedAt: 1,
      })
    }
    if (path === "/cards/issue") {
      return send(200, {
        cardId: "crd_1",
        status: "active",
        userLocked: false,
        providerStatus: null,
        providerLockSynced: true,
        cardHash: new Fr(4242).toString(),
        vault: vault.address.toString(),
        replacedBy: null,
        createdAt: 1,
      })
    }
    if (path === "/key") {
      return send(200, {
        publicKey: k1PublicKeyUncompressedHex(cosignerKey),
        keyHash: (await k1KeyHash(cosignerKey)).toString(),
      })
    }
    if (path === "/cards/add") {
      const at = 1_760_000_000n
      const expiry = at + 600n
      const message = await cardMessage("add", {
        vault: Fr.fromHexString(body.vault),
        cardHash: new Fr(4242),
        at,
        expiry,
      })
      return send(200, {
        vault: body.vault,
        cardHash: new Fr(4242).toString(),
        at: at.toString(),
        expiry: expiry.toString(),
        message: message.toString(),
        signature: wireSig(signK1(COSIGNER_SK, message)),
        signatureHex: "",
      })
    }
    if (path === "/withdrawals") {
      const expiry = 1_760_000_600
      const nonce = new Fr(99)
      // The fake can be told to quote for another controller.
      const controller = body.amount === "7" ? new Fr(6) : ACCOUNT.toField()
      const message = await withdrawMessage({
        vault: Fr.fromHexString(body.vault),
        controller,
        amount: BigInt(body.amount),
        nonce,
        expiry: BigInt(expiry),
      })
      return send(200, {
        vault: body.vault,
        controller: controller.toString(),
        amount: body.amount,
        nonce: nonce.toString(),
        expiry,
        message: message.toString(),
        signature: wireSig(signK1(COSIGNER_SK, message)),
        signatureHex: "",
      })
    }
    if (path === "/cards/details-key") return send(200, { publicKey: pem })
    if (path === "/cards/crd_1/details") {
      const raw = privateDecrypt(
        { key: rsa.privateKey, oaepHash: "sha256", padding: constants.RSA_PKCS1_OAEP_PADDING },
        Buffer.from(body.encryptedSessionKey, "base64"),
      )
      seen.detailsKeyLength = raw.length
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
        expiryMonth: "8",
        expiryYear: "2030",
      })
    }
    if (path === "/vault") {
      return send(409, { error: "The Vault is not synced yet.", code: "no_state" })
    }
    send(404, { error: path, code: "not_found" })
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
  const address = await AztecAddress.random()
  const instance = (await SerializableContractInstance.random()).withAddress(address)
  return {
    index: 0,
    address,
    instance,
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
    claim: async (_v: CardVault, expiry: bigint) => {
      calls.push({ method: "claim", args: [expiry] })
      return { txHash: "0xclaim" }
    },
    claimIfNeeded: async (_v: CardVault, expiry: bigint) => {
      calls.push({ method: "claimIfNeeded", args: [expiry] })
      return undefined
    },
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
      config: { apiUrl: url, cosignerUrl: url, vaultManagerKey: pem },
      msk,
      account: ACCOUNT,
      vaults,
      now: () => 1_760_000_000,
      kyc: { collect: async () => ({ kycProof: "ok" }) },
    })

  beforeAll(async () => {
    vault = await fakeVault()
    ;({ server, url } = await startFakeServices(vault, seen))
  })
  afterAll(() => new Promise<void>((done) => server.close(() => done())))

  it("refuses a call with no session and shows the service's code", async () => {
    const api = new CardApiClient({ baseUrl: url })
    await expect(api.cards()).rejects.toMatchObject({
      name: "CardServiceError",
      status: 401,
      code: "no_session",
    })
    expect(seen.unauthorized).toBeGreaterThan(0)
  })

  it("shows an unreachable service as an error, not as empty data", async () => {
    const api = new CardApiClient({ baseUrl: "http://127.0.0.1:1" })
    const error = await api.cards().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CardServiceError)
    expect((error as CardServiceError).code).toBe("unreachable")
  })

  it("claims the Vault, then registers it in the session with only the key blob and the instance", async () => {
    // Fails if the Vault secret key leaves the device, the registration is not signed, or the claim comes after.
    calls.length = 0
    const client = makeClient()
    await client.openSession(vault)
    expect(client.hasSession).toBe(true)
    expect(calls[0]?.method).toBe("claimIfNeeded")
    expect(seen.sessionSignatureOk).toBe(true)
    const registration = seen.registration as Record<string, string>
    expect(Object.keys(registration).sort()).toEqual([
      "controller",
      "encryptedKeys",
      "instance",
      "vaultAddress",
      "vaultIndex",
    ])
    expect(registration.controller).toBe(ACCOUNT.toString())
    expect(JSON.parse(registration.instance)).toHaveProperty("address", vault.address.toString())
    // 128 bytes: nsk, ivsk, ovsk, tsk. The Vault secret key itself is not in the blob.
    expect(seen.keysBlob).toHaveLength(128)
    expect(seen.keysBlob!.toString("hex")).not.toContain(vault.secretKey.toBuffer().toString("hex"))
    expect(JSON.stringify(registration)).not.toContain(vault.secretKey.toString())
  })

  it("signs the application and sends it with the proof and the terms", async () => {
    const client = makeClient()
    await client.openSession(vault)
    const applicant = {
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.com",
      birthDate: "1815-12-10",
      country: "GB",
    }
    const view = await client.apply(vault, applicant)
    expect(view.status).toBe("pending")
    expect(seen.applicationSignatureOk).toBe(true)
    expect(seen.application).toEqual(applicant)
  })

  it("shows no application as undefined, not as an error", async () => {
    const client = makeClient()
    await client.openSession(vault)
    expect(await client.application()).toBeUndefined()
  })

  it("adds the issued card with a co-signature the Vault would accept", async () => {
    calls.length = 0
    const client = makeClient()
    await client.openSession(vault)
    const card = await client.issueAndAddCard(vault)
    expect(card.cardId).toBe("crd_1")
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

  it("refuses a quote for another controller", async () => {
    // Fails if the wallet sends a withdrawal that the Vault would refuse, or that pays another account.
    calls.length = 0
    const client = makeClient()
    await client.openSession(vault)
    await expect(client.withdraw(vault, 7n)).rejects.toMatchObject({ code: "bad_quote" })
    expect(calls.find((c) => c.method === "withdraw")).toBeUndefined()
  })

  it("reveals card details without the Card API seeing the key or the plaintext", async () => {
    const client = makeClient()
    await client.openSession(vault)
    const details = await client.revealDetails("crd_1")
    expect(details).toEqual({
      number: "4111111111114242",
      cvc: "123",
      expiryMonth: 8,
      expiryYear: 2030,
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
        { encryptedPan: value, encryptedCvc: value, expiryMonth: "1", expiryYear: "2030" },
        key,
      ),
    ).rejects.toThrow()
  })

  it("drives deploy, claim, fund and session in order through the client", async () => {
    // The script path of the end-to-end run: fails if the session opens before the Vault is funded.
    const order: string[] = []
    const scripted = {
      ...vaults,
      derive: async () => vault,
      deploy: async () => {
        order.push("deploy")
        return { txHash: "0xdeploy" }
      },
      claim: async () => {
        order.push("claim")
        return { txHash: "0xclaim" }
      },
      deposit: async (_v: CardVault, amount: bigint) => {
        order.push(`fund ${amount}`)
        return { txHash: "0xfund" }
      },
    } as unknown as CardVaultService
    const client = new CardClient({
      config: { apiUrl: url, cosignerUrl: url, vaultManagerKey: pem },
      msk,
      account: ACCOUNT,
      vaults: scripted,
      now: () => 1_760_000_000,
      kyc: { collect: async () => ({ kycProof: "ok" }) },
    })
    const result = await deployFundAndOpenSession(client, { amount: 1_000n })
    expect(order).toEqual(["deploy", "claim", "fund 1000"])
    expect(result).toMatchObject({
      deployTxHash: "0xdeploy",
      claimTxHash: "0xclaim",
      fundTxHash: "0xfund",
    })
    expect(client.hasSession).toBe(true)
  })

  it("shows a service refusal on balances with its reason", async () => {
    const client = makeClient()
    await client.openSession(vault)
    await expect(client.balances()).rejects.toMatchObject({ code: "no_state", status: 409 })
  })

  it("uses the cosigner client routes", async () => {
    const cosigner = new CosignerClient({ baseUrl: url, token: () => TOKEN })
    const key = await cosigner.key()
    expect(key.publicKey).toBe(k1PublicKeyUncompressedHex(cosignerKey))
  })
})
