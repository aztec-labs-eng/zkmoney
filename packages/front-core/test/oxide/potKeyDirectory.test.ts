// @vitest-environment node
/**
 * A published pot key counts only when the Registry's bootstrap owner for the tag signed it, for this
 * chain, and the key signed that bootstrap back. The host serving records is untrusted.
 */
import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { potKeyPreimage } from "@obsidion/core/constants"
import { derivePotSigningPubkey, encodePotPubkey } from "@obsidion/sdk"

import {
  TagValidationError,
  type RegistryTagResolution,
} from "../../src/core/services/RegistryTagResolver"
import { deriveBootstrapKey } from "../../src/oxide/oxideAccountKeys"
import {
  resolvePublishedPotKey,
  signPotKeyRecord,
  verifyPotKeyRecord,
  type PotKeyRecord,
} from "../../src/oxide/potKeyDirectory"

const CHAIN = 31337
const L2 = `0x${"11".repeat(32)}`

const resolvedAs = (msk: Fr): RegistryTagResolution => ({
  status: "resolved",
  account: `0x${"aa".repeat(20)}`,
  l2Address: L2,
  rollupId: "4",
  sipaStealthPublicKey: { x: 1n, y: 2n },
  xmtpAddress: deriveBootstrapKey(msk).address,
})

function deps(resolution: RegistryTagResolution, record: unknown | null) {
  return {
    resolveTag: vi.fn(async () => resolution),
    fetchRecord: vi.fn(async (_bootstrap: string) => record),
    chainId: CHAIN,
  }
}

describe("published pot keys", () => {
  it("pins the preimage the bootstrap key signs", () => {
    expect(potKeyPreimage(31337n, "0xABcd")).toBe("OBSIDION_POT_KEY_V1:31337:0xabcd")
  })

  it("seats a valid record at the Registry address", async () => {
    const msk = Fr.random()
    const record = await signPotKeyRecord(msk, CHAIN)
    const d = deps(resolvedAs(msk), record)
    expect(await resolvePublishedPotKey("bob", d)).toEqual({
      l2Address: L2,
      pubkey: encodePotPubkey(await derivePotSigningPubkey(msk)),
    })
    expect(d.fetchRecord).toHaveBeenCalledWith(deriveBootstrapKey(msk).address.toLowerCase())
  })

  it("is null for a tag that does not resolve, or is invalid", async () => {
    const record = await signPotKeyRecord(Fr.random(), CHAIN)
    expect(await resolvePublishedPotKey("ghost", deps({ status: "notFound" }, record))).toBeNull()
    expect(await resolvePublishedPotKey("old", deps({ status: "staleRollup" }, record))).toBeNull()
    const invalid = {
      ...deps({ status: "notFound" }, record),
      resolveTag: async () => {
        throw new TagValidationError("Invalid tag")
      },
    }
    expect(await resolvePublishedPotKey("not a tag!", invalid)).toBeNull()
  })

  it("is null when nothing is published", async () => {
    const msk = Fr.random()
    expect(await resolvePublishedPotKey("bob", deps(resolvedAs(msk), null))).toBeNull()
  })

  it("ignores a record the bootstrap owner did not sign", async () => {
    const msk = Fr.random()
    const forged: PotKeyRecord = {
      ...(await signPotKeyRecord(Fr.random(), CHAIN)),
      bootstrap: deriveBootstrapKey(msk).address.toLowerCase(),
    }
    expect(await resolvePublishedPotKey("bob", deps(resolvedAs(msk), forged))).toBeNull()
  })

  it("ignores another account's valid record served for this tag", async () => {
    const msk = Fr.random()
    const other = await signPotKeyRecord(Fr.random(), CHAIN)
    expect(await resolvePublishedPotKey("bob", deps(resolvedAs(msk), other))).toBeNull()
  })

  it("ignores a key its publisher cannot sign with", async () => {
    // Mallory publishes Bob's real key under her own name, with Bob's own binding replayed.
    const mallory = Fr.random()
    const bob = await signPotKeyRecord(Fr.random(), CHAIN)
    const bootstrap = deriveBootstrapKey(mallory)
    const rogue: PotKeyRecord = {
      bootstrap: bootstrap.address.toLowerCase(),
      chainId: CHAIN,
      pubkey: bob.pubkey,
      signature: await bootstrap.signMessage({ message: potKeyPreimage(CHAIN, bob.pubkey) }),
      keySignature: bob.keySignature,
    }
    expect(await resolvePublishedPotKey("mallory", deps(resolvedAs(mallory), rogue))).toBeNull()
  })

  it("ignores a record made for another chain", async () => {
    const msk = Fr.random()
    const record = await signPotKeyRecord(msk, 1)
    expect(await resolvePublishedPotKey("bob", deps(resolvedAs(msk), record))).toBeNull()
    // Relabelling the chain breaks the bootstrap signature.
    expect(
      await verifyPotKeyRecord(
        { ...record, chainId: CHAIN },
        { bootstrap: record.bootstrap, chainId: CHAIN },
      ),
    ).toBe(false)
  })

  it("ignores malformed records", async () => {
    const msk = Fr.random()
    const record = await signPotKeyRecord(msk, CHAIN)
    const expected = { bootstrap: record.bootstrap, chainId: CHAIN }
    expect(await verifyPotKeyRecord(record, expected)).toBe(true)
    for (const bad of [
      null,
      "record",
      { ...record, pubkey: record.pubkey.toUpperCase() },
      { ...record, signature: "0x1234" },
      { ...record, keySignature: "0x" },
      { ...record, chainId: String(CHAIN) },
    ]) {
      expect(await verifyPotKeyRecord(bad, expected)).toBe(false)
    }
  })

  it("throws on transport failure, so a caller can tell it from absence", async () => {
    const msk = Fr.random()
    const down = {
      ...deps(resolvedAs(msk), null),
      fetchRecord: async () => {
        throw new Error("503")
      },
    }
    await expect(resolvePublishedPotKey("bob", down)).rejects.toThrow("503")
    const rpcDown = {
      ...deps(resolvedAs(msk), null),
      resolveTag: async (): Promise<RegistryTagResolution> => {
        throw new Error("rpc down")
      },
    }
    await expect(resolvePublishedPotKey("bob", rpcDown)).rejects.toThrow("rpc down")
  })
})
