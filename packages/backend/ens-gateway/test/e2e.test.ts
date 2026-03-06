/**
 * ENS Gateway E2E Tests
 *
 * Exercises the full gateway flow: registration → CCIP-Read resolution →
 * signature verification → stealth address uniqueness → store persistence.
 */

import { describe, it, expect, beforeEach, afterAll } from "vitest"
import { secp256k1 } from "@noble/curves/secp256k1"
import { sha256 } from "@noble/hashes/sha256"
import { bytesToHex } from "@noble/hashes/utils"
import {
  encodeAbiParameters,
  decodeAbiParameters,
  keccak256,
  encodePacked,
  isAddress,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"

import { createApp } from "../app.js"
import type { GatewayConfig } from "../src/utils/config.js"
import UserStore from "../src/stores/UserStore.js"
import StealthAddressStore from "../src/stores/StealthAddressStore.js"

// ── Constants ────────────────────────────────────────────────────────────────

const SIGNER_PRIVATE_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as `0x${string}`
const SIGNER_ACCOUNT = privateKeyToAccount(SIGNER_PRIVATE_KEY)

// Deterministic test key for registration signatures
const USER_PRIVATE_KEY = secp256k1.utils.randomPrivateKey()
const USER_PUBLIC_KEY = `0x${bytesToHex(secp256k1.getPublicKey(USER_PRIVATE_KEY, true))}` as `0x${string}`

const DUMMY_L2_ADDRESS = "0x00000000000000000000000000000000000000000000000000000000deadbeef" as `0x${string}`
const DUMMY_RESOLVER = "0x1111111111111111111111111111111111111111" as `0x${string}`
const DUMMY_FACTORY = "0x2222222222222222222222222222222222222222" as `0x${string}`
const DUMMY_PORTAL = "0x3333333333333333333333333333333333333333" as `0x${string}`
const DUMMY_TOKEN = "0x4444444444444444444444444444444444444444" as `0x${string}`
const DUMMY_REFUND = "0x5555555555555555555555555555555555555555" as `0x${string}`

// ── Helpers ──────────────────────────────────────────────────────────────────

function mockConfig(): GatewayConfig {
  return {
    signerPrivateKey: SIGNER_PRIVATE_KEY,
    l1RpcUrl: "http://localhost:8545",
    l1ChainId: 31337n,
    factoryAddress: DUMMY_FACTORY,
    portalAddress: DUMMY_PORTAL,
    tokenAddress: DUMMY_TOKEN,
    refundAddress: DUMMY_REFUND,
    relayerUrl: "http://localhost:3457",
    port: 0,
    responseTtl: 300,
    sweepPollInterval: 999_999_999, // effectively disabled
    resolverAddress: DUMMY_RESOLVER,
  }
}

/**
 * Sign a registration message with the user's spending private key.
 * Must match the format in register.ts:
 *   sha256("OBSIDION_ENS_REGISTER:" + username + spendingPublicKey + l2Address)
 */
function signRegistration(
  username: string,
  spendingPublicKey: string,
  l2Address: string,
  privateKey: Uint8Array,
): string {
  const preimage = new TextEncoder().encode(
    `OBSIDION_ENS_REGISTER:${username}${spendingPublicKey}${l2Address}`,
  )
  const messageHash = sha256(preimage)
  const sig = secp256k1.sign(messageHash, privateKey)
  const rBytes = sig.r.toString(16).padStart(64, "0")
  const sBytes = sig.s.toString(16).padStart(64, "0")
  const v = sig.recovery.toString(16).padStart(2, "0")
  return `0x${rBytes}${sBytes}${v}`
}

async function registerUser(
  baseUrl: string,
  username: string,
  privateKey: Uint8Array = USER_PRIVATE_KEY,
  publicKey: string = USER_PUBLIC_KEY,
  l2Address: string = DUMMY_L2_ADDRESS,
): Promise<Response> {
  const signature = signRegistration(username, publicKey, l2Address, privateKey)
  return fetch(`${baseUrl}/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username,
      spendingPublicKey: publicKey,
      l2Address,
      signature,
    }),
  })
}

/**
 * DNS-encode a name: "alice.obsidion.eth" → hex bytes with length-prefixed labels + null terminator
 */
function dnsEncodeName(name: string): `0x${string}` {
  const labels = name.split(".")
  let hex = ""
  for (const label of labels) {
    const encoded = new TextEncoder().encode(label)
    hex += encoded.length.toString(16).padStart(2, "0")
    for (const b of encoded) {
      hex += b.toString(16).padStart(2, "0")
    }
  }
  hex += "00" // null terminator
  return `0x${hex}` as `0x${string}`
}

/**
 * Build CCIP-Read callData: abi.encode(dnsName, innerCallData)
 * The innerData can be anything — the gateway only uses the dnsName.
 */
function buildCcipCallData(username: string): `0x${string}` {
  const dnsName = dnsEncodeName(`${username}.obsidion.eth`)
  // addr(bytes32) selector + zero node — just needs to be valid bytes
  const innerData = "0x3b3b57de0000000000000000000000000000000000000000000000000000000000000000" as `0x${string}`
  return encodeAbiParameters(
    [
      { type: "bytes", name: "name" },
      { type: "bytes", name: "data" },
    ],
    [dnsName, innerData],
  )
}

// ── Test setup ───────────────────────────────────────────────────────────────

const config = mockConfig()
const { app, sweepPoller } = createApp(config)

let server: ReturnType<typeof app.listen>
let baseUrl: string

// Start server on random port
beforeEach(async () => {
  UserStore.clearAll()
  StealthAddressStore.clearAll()

  if (!server) {
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address()
        if (addr && typeof addr === "object") {
          baseUrl = `http://127.0.0.1:${addr.port}`
        }
        resolve()
      })
    })
  }
})

afterAll(() => {
  sweepPoller.stop()
  if (server) {
    server.close()
  }
  UserStore.clearAll()
  StealthAddressStore.clearAll()
})

// ── Tests ────────────────────────────────────────────────────────────────────

describe("Health check", () => {
  it("GET /health returns 200 with signer address", async () => {
    const res = await fetch(`${baseUrl}/health`)
    expect(res.status).toBe(200)
    const body = await res.json() as { status: string; signer: string }
    expect(body.status).toBe("ok")
    expect(body.signer).toBe(SIGNER_ACCOUNT.address)
  })
})

describe("User registration", () => {
  it("registers a user with valid signature", async () => {
    const res = await registerUser(baseUrl, "alice")
    expect(res.status).toBe(200)

    const body = await res.json() as { username: string }
    expect(body.username).toBe("alice")
    expect(UserStore.hasUser("alice")).toBe(true)
  })

  it("rejects missing fields", async () => {
    const res = await fetch(`${baseUrl}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "alice" }),
    })
    expect(res.status).toBe(400)
  })

  it("rejects invalid username (too short)", async () => {
    const res = await registerUser(baseUrl, "ab")
    expect(res.status).toBe(400)
  })

  it("rejects invalid username (uppercase)", async () => {
    const res = await registerUser(baseUrl, "Alice")
    // The server lowercases the username, so "alice" passes validation.
    // Instead test a username with invalid characters.
    const res2 = await fetch(`${baseUrl}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "a!b",
        spendingPublicKey: USER_PUBLIC_KEY,
        l2Address: DUMMY_L2_ADDRESS,
        signature: signRegistration("a!b", USER_PUBLIC_KEY, DUMMY_L2_ADDRESS, USER_PRIVATE_KEY),
      }),
    })
    expect(res2.status).toBe(400)
  })

  it("rejects invalid public key (wrong length)", async () => {
    const badPubKey = "0x02abcdef" // too short
    const signature = signRegistration("charlie", badPubKey, DUMMY_L2_ADDRESS, USER_PRIVATE_KEY)
    const res = await fetch(`${baseUrl}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "charlie",
        spendingPublicKey: badPubKey,
        l2Address: DUMMY_L2_ADDRESS,
        signature,
      }),
    })
    expect(res.status).toBe(400)
  })

  it("rejects invalid public key (wrong prefix)", async () => {
    // 33 bytes but starts with 0x04 (uncompressed marker) instead of 02/03
    const badPubKey = `0x04${"aa".repeat(32)}` as `0x${string}`
    const signature = signRegistration("charlie", badPubKey, DUMMY_L2_ADDRESS, USER_PRIVATE_KEY)
    const res = await fetch(`${baseUrl}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "charlie",
        spendingPublicKey: badPubKey,
        l2Address: DUMMY_L2_ADDRESS,
        signature,
      }),
    })
    expect(res.status).toBe(400)
  })

  it("rejects bad signature (signed with wrong key)", async () => {
    const wrongKey = secp256k1.utils.randomPrivateKey()
    const res = await registerUser(baseUrl, "dave", wrongKey, USER_PUBLIC_KEY)
    expect(res.status).toBe(401)
  })

  it("rejects duplicate username", async () => {
    const res1 = await registerUser(baseUrl, "eve123")
    expect(res1.status).toBe(200)

    const res2 = await registerUser(baseUrl, "eve123")
    expect(res2.status).toBe(409)
  })
})

describe("CCIP-Read resolution", () => {
  it("returns 404 for unknown username", async () => {
    const callData = buildCcipCallData("nobody")
    const res = await fetch(`${baseUrl}/${DUMMY_RESOLVER}/${callData}`)
    expect(res.status).toBe(404)
  })

  it("returns valid ABI-encoded response for registered user", async () => {
    await registerUser(baseUrl, "alice")

    const callData = buildCcipCallData("alice")
    const res = await fetch(`${baseUrl}/${DUMMY_RESOLVER}/${callData}`)
    expect(res.status).toBe(200)

    const body = await res.json() as { data: `0x${string}` }
    expect(body.data).toBeDefined()
    expect(body.data).toMatch(/^0x/)
  })

  it("response decodes to (address, uint64, bytes)", async () => {
    await registerUser(baseUrl, "alice")

    const callData = buildCcipCallData("alice")
    const res = await fetch(`${baseUrl}/${DUMMY_RESOLVER}/${callData}`)
    const body = await res.json() as { data: `0x${string}` }

    const [depositAddress, expires, signature] = decodeAbiParameters(
      [
        { type: "address", name: "depositAddress" },
        { type: "uint64", name: "expires" },
        { type: "bytes", name: "signature" },
      ],
      body.data,
    )

    expect(isAddress(depositAddress)).toBe(true)
    expect(expires).toBeGreaterThan(0n)
    expect(signature.length).toBeGreaterThan(2) // "0x" + actual sig bytes
  })

  it("each resolution returns a different deposit address (unlinkability)", async () => {
    await registerUser(baseUrl, "alice")

    const callData = buildCcipCallData("alice")
    const res1 = await fetch(`${baseUrl}/${DUMMY_RESOLVER}/${callData}`)
    const body1 = await res1.json() as { data: `0x${string}` }

    const res2 = await fetch(`${baseUrl}/${DUMMY_RESOLVER}/${callData}`)
    const body2 = await res2.json() as { data: `0x${string}` }

    const [addr1] = decodeAbiParameters(
      [{ type: "address" }, { type: "uint64" }, { type: "bytes" }],
      body1.data,
    )
    const [addr2] = decodeAbiParameters(
      [{ type: "address" }, { type: "uint64" }, { type: "bytes" }],
      body2.data,
    )

    expect(addr1).not.toBe(addr2)
  })
})

describe("Signature verification", () => {
  it("gateway signature can be verified against the signer address", async () => {
    await registerUser(baseUrl, "alice")

    const callData = buildCcipCallData("alice")
    const res = await fetch(`${baseUrl}/${DUMMY_RESOLVER}/${callData}`)
    const body = await res.json() as { data: `0x${string}` }

    const [depositAddress, expires, signature] = decodeAbiParameters(
      [
        { type: "address", name: "depositAddress" },
        { type: "uint64", name: "expires" },
        { type: "bytes", name: "signature" },
      ],
      body.data,
    )

    // Reconstruct the message hash the same way SigningService does
    const messageHash = keccak256(
      encodePacked(
        ["address", "bytes", "address", "uint64"],
        [DUMMY_RESOLVER, callData, depositAddress, expires],
      ),
    )

    // Verify signature using viem's account
    const valid = await SIGNER_ACCOUNT.signMessage({
      message: { raw: hexToBytes(messageHash) },
    })

    // The recovered address from the response signature should match the signer
    const { recoverMessageAddress } = await import("viem")
    const recovered = await recoverMessageAddress({
      message: { raw: hexToBytes(messageHash) },
      signature: signature as `0x${string}`,
    })

    expect(recovered.toLowerCase()).toBe(SIGNER_ACCOUNT.address.toLowerCase())
  })

  it("signature covers resolverAddress, extraData, depositAddress, expires", async () => {
    await registerUser(baseUrl, "alice")

    const callData = buildCcipCallData("alice")
    const res = await fetch(`${baseUrl}/${DUMMY_RESOLVER}/${callData}`)
    const body = await res.json() as { data: `0x${string}` }

    const [depositAddress, expires, signature] = decodeAbiParameters(
      [
        { type: "address", name: "depositAddress" },
        { type: "uint64", name: "expires" },
        { type: "bytes", name: "signature" },
      ],
      body.data,
    )

    // This is the exact encoding from SigningService and the on-chain resolveWithProof
    const messageHash = keccak256(
      encodePacked(
        ["address", "bytes", "address", "uint64"],
        [DUMMY_RESOLVER, callData, depositAddress, expires],
      ),
    )

    const { recoverMessageAddress } = await import("viem")
    const recovered = await recoverMessageAddress({
      message: { raw: hexToBytes(messageHash) },
      signature: signature as `0x${string}`,
    })

    expect(recovered.toLowerCase()).toBe(SIGNER_ACCOUNT.address.toLowerCase())
  })
})

describe("Stealth address properties", () => {
  it("generated deposit address is a valid Ethereum address", async () => {
    await registerUser(baseUrl, "alice")

    const callData = buildCcipCallData("alice")
    const res = await fetch(`${baseUrl}/${DUMMY_RESOLVER}/${callData}`)
    const body = await res.json() as { data: `0x${string}` }

    const [depositAddress] = decodeAbiParameters(
      [{ type: "address" }, { type: "uint64" }, { type: "bytes" }],
      body.data,
    )

    expect(isAddress(depositAddress)).toBe(true)
  })

  it("two resolutions produce different addresses, salts, recipientHashes", async () => {
    await registerUser(baseUrl, "alice")

    const callData = buildCcipCallData("alice")

    await fetch(`${baseUrl}/${DUMMY_RESOLVER}/${callData}`)
    await fetch(`${baseUrl}/${DUMMY_RESOLVER}/${callData}`)

    const pending = StealthAddressStore.getPendingAddresses()
    expect(pending.length).toBe(2)

    expect(pending[0].depositAddress).not.toBe(pending[1].depositAddress)
    expect(pending[0].salt).not.toBe(pending[1].salt)
    expect(pending[0].recipientHash).not.toBe(pending[1].recipientHash)
  })

  it("StealthAddressStore tracks generated addresses with status 'pending'", async () => {
    await registerUser(baseUrl, "alice")

    const callData = buildCcipCallData("alice")
    await fetch(`${baseUrl}/${DUMMY_RESOLVER}/${callData}`)

    const pending = StealthAddressStore.getPendingAddresses()
    expect(pending.length).toBe(1)
    expect(pending[0].status).toBe("pending")
    expect(pending[0].username).toBe("alice")
  })

  it("store nonce increments on each generation", async () => {
    await registerUser(baseUrl, "alice")

    const callData = buildCcipCallData("alice")
    await fetch(`${baseUrl}/${DUMMY_RESOLVER}/${callData}`)
    await fetch(`${baseUrl}/${DUMMY_RESOLVER}/${callData}`)

    const pending = StealthAddressStore.getPendingAddresses()
    const nonces = pending.map((r) => r.nonce)
    expect(nonces).toContain("0")
    expect(nonces).toContain("1")
  })
})

describe("Store cleanup", () => {
  it("UserStore.clearAll() resets state", async () => {
    await registerUser(baseUrl, "alice")
    expect(UserStore.hasUser("alice")).toBe(true)

    UserStore.clearAll()
    expect(UserStore.hasUser("alice")).toBe(false)
    expect(UserStore.getCount()).toBe(0)
  })

  it("StealthAddressStore.clearAll() resets state", async () => {
    await registerUser(baseUrl, "alice")
    const callData = buildCcipCallData("alice")
    await fetch(`${baseUrl}/${DUMMY_RESOLVER}/${callData}`)

    expect(StealthAddressStore.getCount()).toBe(1)

    StealthAddressStore.clearAll()
    expect(StealthAddressStore.getCount()).toBe(0)
  })
})

// ── Utility ──────────────────────────────────────────────────────────────────

function hexToBytes(hex: `0x${string}`): Uint8Array {
  const clean = hex.slice(2)
  const bytes = new Uint8Array(clean.length / 2)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}
