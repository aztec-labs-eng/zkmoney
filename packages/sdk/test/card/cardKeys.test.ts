import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/aztec.js/contracts"
import { Fr, Point } from "@aztec-labs/aztec.js/fields"
import { ContractInstanceWithAddressSchema } from "@aztec-labs/stdlib/contract"
import { Schnorr, SchnorrSignature } from "@aztec-labs/foundation/crypto/schnorr"
import { CardVaultContractArtifact } from "../../src/card/CardVault.js"
import { deriveCardKeys, deriveCardSalt } from "../../src/card/cardKeys.js"
import { requestHash, signRequest } from "../../src/card/cardCrypto.js"
import { planVault, registrationBody, type CardProgramValues } from "../../src/card/vaultPlan.js"

const address = (n: number) => AztecAddress.fromNumberUnsafe(n).toString()
const program: CardProgramValues = {
  token: address(11),
  settlementAccount: address(12),
  registry: address(13),
  rateCap: 5000n,
  userChangeDelay: 3600n,
  exitDelay: 86400n,
  perTxnCap: 500n,
  perDayCap: 1000n,
}
const msk = new Fr(123456789n)
const account = address(99)

describe("card key derivation", () => {
  it("gives the same keys for the same master secret and index", async () => {
    const a = await deriveCardKeys(msk, 0)
    const b = await deriveCardKeys(msk, 0)
    expect(b.vaultSecretKey.toString()).toBe(a.vaultSecretKey.toString())
    expect(b.apiPk.x.toString()).toBe(a.apiPk.x.toString())
    expect(b.recoveryPk.y.toString()).toBe(a.recoveryPk.y.toString())
  })

  it("gives different keys for another index, another secret and each purpose", async () => {
    const a = await deriveCardKeys(msk, 0)
    const other = await deriveCardKeys(msk, 1)
    const stranger = await deriveCardKeys(new Fr(5n), 0)
    expect(other.vaultSecretKey.equals(a.vaultSecretKey)).toBe(false)
    expect(stranger.vaultSecretKey.equals(a.vaultSecretKey)).toBe(false)
    const purposes = [
      a.vaultSecretKey,
      a.salt,
      new Fr(a.apiKey.toBigInt()),
      new Fr(a.recoveryKey.toBigInt()),
    ]
    expect(new Set(purposes.map(String)).size).toBe(4)
  })

  it("derives the card salt per card", () => {
    expect(deriveCardSalt(msk, 0, "card-1").equals(deriveCardSalt(msk, 0, "card-1"))).toBe(true)
    expect(deriveCardSalt(msk, 0, "card-1").equals(deriveCardSalt(msk, 0, "card-2"))).toBe(false)
  })
})

describe("the Vault plan", () => {
  it("gives the same address on a new device, and the same one for another account", async () => {
    const keys = await deriveCardKeys(msk, 0)
    const a = await planVault({ artifact: CardVaultContractArtifact, keys, account, program })
    const again = await planVault({
      artifact: CardVaultContractArtifact,
      keys: await deriveCardKeys(msk, 0),
      account,
      program,
    })
    const other = await planVault({
      artifact: CardVaultContractArtifact,
      keys,
      account: address(100),
      program,
    })
    expect(again.address).toBe(a.address)
    // A universal deployment: no account is in the address.
    expect(other.address).toBe(a.address)
    expect(a.instance.deployer.isZero()).toBe(true)
  })

  it("registers the twelve constructor values that give its address", async () => {
    const keys = await deriveCardKeys(msk, 0)
    const plan = await planVault({ artifact: CardVaultContractArtifact, keys, account, program })
    const body = registrationBody(plan)
    expect(body.constructorArgs).toHaveLength(12)
    // The Card System parses the instance with this schema.
    expect(ContractInstanceWithAddressSchema.parse(body.instance).address.toString()).toBe(
      body.vault,
    )
    // The Card System's check: recompute the address from the instance and the arguments.
    const instance = body.instance as typeof plan.instance
    const recomputed = await getContractInstanceFromInstantiationParams(CardVaultContractArtifact, {
      constructorArgs: body.constructorArgs.map((x) => Fr.fromHexString(x)),
      salt: Fr.fromHexString(String((instance as { salt: unknown }).salt)),
      publicKeys: plan.instance.publicKeys,
      deployer: plan.instance.deployer,
    })
    expect(recomputed.address.toString()).toBe(body.vault)
    expect(body.apiPk).toEqual({ x: keys.apiPk.x.toString(), y: keys.apiPk.y.toString() })
    expect(Object.keys(body.keys).sort()).toEqual(["fbpk", "ivsk", "msgpk", "nhsk", "ovsk", "tsk"])
  })
})

describe("the request signature", () => {
  // The Card System's `requestHash` in `packages/card-system/src/crypto.ts`, written as it is there.
  const reference = (method: string, path: string, body: string, time: string) =>
    Fr.fromBufferReduce(
      createHash("sha256")
        .update(`${method}\n${path}\n${time}\n`)
        .update(createHash("sha256").update(body).digest("hex"))
        .digest(),
    )

  it("hashes a request as the Card System does", () => {
    for (const body of ["", '{"a":1}']) {
      expect(
        requestHash("POST", "/v1/vaults", body, "1700000000").equals(
          reference("POST", "/v1/vaults", body, "1700000000"),
        ),
      ).toBe(true)
    }
  })

  it("verifies under the API public key", async () => {
    const keys = await deriveCardKeys(msk, 0)
    const signature = await signRequest(keys.apiKey, "GET", "/v1/me", "", "1700000000")
    const point = new Point(keys.apiPk.x, keys.apiPk.y, false)
    const ok = await new Schnorr().verifySignature(
      reference("GET", "/v1/me", "", "1700000000"),
      point,
      new SchnorrSignature(Buffer.from(signature.replace(/^0x/, ""), "hex")),
    )
    expect(ok).toBe(true)
  })
})
