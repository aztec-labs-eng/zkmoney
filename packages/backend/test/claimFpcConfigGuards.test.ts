/**
 * Both guards protect ClaimFPC's one-shot immutable config: the domain owner it verifies
 * NameClaims against, and the (factory, implementation) pair its account derivation commits to.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"
import { Network } from "@obsidion/core/constants"
import { assertFactoryImplementation, resolveDomainOwnerPubKey } from "../src/claimFpcConfig.js"

// anvil's first dev key — any well-formed secp256k1 key works here.
const RAW_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
const PIN = ("0x04" + "ab".repeat(64)) as Hex

let dir: string
let envFile: string

beforeEach(() => {
  delete process.env.CLAIM_FPC_DOMAIN_OWNER_PUBKEY
  delete process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY
  dir = mkdtempSync(join(tmpdir(), "claimfpc-guards-"))
  envFile = join(dir, ".env.sandbox")
  writeFileSync(envFile, `OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY=${RAW_KEY}\n`)
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe("resolveDomainOwnerPubKey", () => {
  it("returns the explicit pin on any network", async () => {
    process.env.CLAIM_FPC_DOMAIN_OWNER_PUBKEY = PIN
    expect(await resolveDomainOwnerPubKey({ network: Network.MAINNET, envFile })).toBe(PIN)
  })

  it("derives from the ambient private key on sandbox", async () => {
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = RAW_KEY
    const pub = await resolveDomainOwnerPubKey({ network: Network.SANDBOX })
    expect(pub.startsWith("0x04")).toBe(true)
  })

  it("derives from the env file on sandbox", async () => {
    const pub = await resolveDomainOwnerPubKey({ network: Network.SANDBOX, envFile })
    expect(pub.startsWith("0x04")).toBe(true)
  })

  it.each([[Network.MAINNET], [Network.TESTNET]])(
    "ignores both raw-key sources on %s",
    async (network) => {
      // Both an ambient key and a readable sandbox env file: neither may become the immutable
      // domain owner off sandbox — with no pin and no account-service, resolution must fail.
      process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = RAW_KEY
      await expect(resolveDomainOwnerPubKey({ network, envFile })).rejects.toThrow(
        /cannot resolve the domain owner/,
      )
    },
  )
})

describe("assertFactoryImplementation", () => {
  const FACTORY = ("0x" + "fa".repeat(20)) as Hex
  const IMPL = ("0x" + "1e".repeat(20)) as Hex
  const ZERO = ("0x" + "0".repeat(40)) as Hex

  it("accepts a non-zero, code-bearing implementation", async () => {
    const l1 = { getCode: vi.fn().mockResolvedValue("0x6080" as Hex) }
    await expect(assertFactoryImplementation(l1, FACTORY, IMPL)).resolves.toBeUndefined()
    expect(l1.getCode).toHaveBeenCalledWith({ address: IMPL })
  })

  it("rejects a zero implementation without a code lookup", async () => {
    const l1 = { getCode: vi.fn() }
    await expect(assertFactoryImplementation(l1, FACTORY, ZERO)).rejects.toThrow(
      /zero implementation/,
    )
    expect(l1.getCode).not.toHaveBeenCalled()
  })

  it.each([
    ["empty code", "0x" as Hex],
    ["no code", undefined],
  ])("rejects an implementation with %s", async (_label, code) => {
    const l1 = { getCode: vi.fn().mockResolvedValue(code) }
    await expect(assertFactoryImplementation(l1, FACTORY, IMPL)).rejects.toThrow(/carries no code/)
  })
})
