import { Fr } from "@aztec-labs/aztec.js/fields"
import { describe, expect, it } from "vitest"
import { loadCardArtifacts } from "../src/artifacts.js"
import { vaultInstance, vaultKeysOf } from "../src/derive.js"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { COSIG_ADD_CARD, COSIG_BIND, COSIG_WITHDRAW, cosigDigest, toHex } from "../src/p256.js"

// Vectors come from `packages/chain` of the card repo (`vaultKeysOf`, `vaultInstance`, `cosigDigest`) at the same
// account secret and program config. A change in either side fails this test.
const SECRET = new Fr(0x1234567890abcdefn)

const VECTORS = [
  {
    index: 0,
    secretKey: "0x04cde686f872021bb2006bfb5e197b496aab06b50e319495381a5ffd3d772aae",
    salt: "0x0372007b8f4b163bcebfbd697496ddec32c4576f998a2bc7a4a949e01cd7e5d7",
    recoverySecret: "0x02dbc06adb9f87dfbd026b90cce483d77fe671226ed800e7ec5e51c45d0bb618",
    recoveryHash: "0x253ebc5baeb3e94ddb77dc53bd1a2f78e8894c2882104925ee1f0fa4491be89a",
  },
  {
    index: 1,
    secretKey: "0x2c29def7ad133153f799291e7737bed27362807dd992bf34f243f50eecb32e1a",
    salt: "0x0e70ab3a9ade13387eb77dbd1ea3b436a1d41941a652999ceb8e6505f4847ffa",
    recoverySecret: "0x14264f10d3da8bf9ea54bf13e0870e0d3b3d392122a19f362f26e4e9eac8b83e",
    recoveryHash: "0x2d87cbb6a0675c27a9f0306e1554dae6d2de3dd52a3fb139f11249759dccf9c5",
  },
  {
    index: 7,
    secretKey: "0x1d4d740ef50f26ce771d6835b89d21bda28e029179c69ce7a231ba6deb9cf52f",
    salt: "0x15b63fe270e48d5c8bfd87ad7246ef4069b906707b2658ca01e41b0039c3e33a",
    recoverySecret: "0x0a140b56291d23c708eb3192779066c65119e127070c55ecf81670d5c3d40b9d",
    recoveryHash: "0x18944b2f8d7570f62136b56ce387b2a41cb175003ac0022fdc01e836ce931b1a",
  },
]

describe("Vault derivation", () => {
  it.each(VECTORS)("matches the card repo at index $index", async (v) => {
    const keys = await vaultKeysOf(SECRET, v.index)
    expect(keys.secretKey.toString()).toBe(v.secretKey)
    expect(keys.salt.toString()).toBe(v.salt)
    expect(keys.recoverySecret.toString()).toBe(v.recoverySecret)
    expect(keys.recoveryHash.toString()).toBe(v.recoveryHash)
  })

  it("gives another account secret another Vault", async () => {
    const other = await vaultKeysOf(new Fr(5n), 0)
    expect(other.secretKey.toString()).not.toBe(VECTORS[0]!.secretKey)
  })

  it("gives the Vault address from the account secret, the index and the program only", async () => {
    const cfg = {
      token: new AztecAddress(new Fr(11n)),
      registry: new AztecAddress(new Fr(12n)),
      pca: new AztecAddress(new Fr(13n)),
      unitsPerCent: 10000n,
      maxTransferUnits: 2583n * 10n ** 18n,
    }
    const { vault } = await loadCardArtifacts()
    const keys = await vaultKeysOf(SECRET, 0)
    const instance = await vaultInstance(cfg, keys, vault)
    expect(instance.address.toString()).toBe(
      "0x0368ec15a11b2da156108e0bf2c7d5a1858f0c2a920de4ec18b572b15845dccf",
    )
    expect(instance.deployer.isZero()).toBe(true)
  })
})

describe("Co-signature digests", () => {
  it("match the card repo", () => {
    const hex = (d: Uint8Array) => toHex(d)
    expect(hex(cosigDigest(COSIG_WITHDRAW, 5n, 100n, 7n, 1000n))).toBe(
      "9e3ac4e273ae5dd5328a9affba99f6e088e64353c534b63b85b1d59e58197a01",
    )
    expect(hex(cosigDigest(COSIG_ADD_CARD, 5n, 100n, 7n, 1000n))).toBe(
      "e179cee721699005a550fe3df35e3dcd0310e1793708c96e8a21b3d8e683253b",
    )
    expect(hex(cosigDigest(COSIG_BIND, 5n, 100n, 0n, 0n))).toBe(
      "1aef02e64d5b1204b71ea9f9228c57c4d2811d5ca28bcd7e499b61cd2a0aef4d",
    )
  })
})
