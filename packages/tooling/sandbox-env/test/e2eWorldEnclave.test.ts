// The world's mock enclave copies how tee-enclave builds its key material (scripts/e2e-world/enclave.ts). These
// cases hold the copy to the pinned tee-enclave: the same material shape, and keys its runtime can use.
import { sealRequest } from "@oxide/oxide-lib/encryption.js"
import { EnclaveSession } from "@oxide/tee-enclave/rpc.js"
import { SignatureBudget } from "@oxide/tee-enclave/signature_budget.js"
import {
  createEnclaveKeyMaterial,
  fromWorkerData,
  toWorkerData,
} from "@oxide/tee-enclave/worker_data.js"
import { describe, expect, it } from "vitest"
import { seededKeyMaterial } from "../scripts/e2e-world/enclave"

const attest = async (userData: Buffer) => Buffer.concat([Buffer.from("stub:"), userData])

/** Every key path of a value, as the material's shape. */
const shape = (value: unknown, at = ""): string[] =>
  value && typeof value === "object" && !Buffer.isBuffer(value) && !ArrayBuffer.isView(value)
    ? Object.entries(value).flatMap(([key, inner]) => [
        `${at}${key}`,
        ...shape(inner, `${at}${key}.`),
      ])
    : []

describe("the E2E world's seeded enclave key material", () => {
  it("has the shape tee-enclave's own key material has", async () => {
    const ours = await seededKeyMaterial("seed", attest)
    const theirs = await createEnclaveKeyMaterial({ attest })
    expect(shape(ours).sort()).toEqual(shape(theirs).sort())
  })

  it("derives the same keys from a seed on every boot, and other keys from another seed", async () => {
    const [a, again, other] = await Promise.all([
      seededKeyMaterial("seed", attest),
      seededKeyMaterial("seed", attest),
      seededKeyMaterial("other", attest),
    ])
    expect(again.attestation.userData).toEqual(a.attestation.userData)
    expect(again.attestation.attestation.equals(a.attestation.attestation)).toBe(true)
    expect(
      other.attestation.userData.encryptionPublicKey.equals(
        a.attestation.userData.encryptionPublicKey,
      ),
    ).toBe(false)
    expect(other.attestation.userData.publicKeyX).not.toEqual(a.attestation.userData.publicKeyX)
  })

  it("opens a request sealed to its key in tee-enclave's session, across the worker clone", async () => {
    const material = await seededKeyMaterial("seed", attest)
    const { material: cloned, budget } = fromWorkerData(
      structuredClone(toWorkerData(material, new SignatureBudget(10))),
    )
    const session = new EnclaveSession(cloned, budget)
    const sealed = await sealRequest(material.encryptionKeypair.publicKey, Buffer.from("ping"))
    const opened = await session.openEncryptedPayload(sealed.wirePayload, undefined)
    expect(opened.innerPlaintext.toString("utf8")).toBe("ping")
    const response = await opened.sealResponse(Buffer.from("pong"))
    expect((await sealed.openResponse(response)).toString("utf8")).toBe("pong")
  })
})
