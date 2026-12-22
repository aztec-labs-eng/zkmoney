import { NATIVE_LOCK_KEY } from "@obsidion/passkey-web"
import { expect, test, type Page } from "../support/test"
import type { AuthenticatorPosture } from "../support/browser"
import { addVirtualAuthenticator } from "../support/browser"

type Observed = {
  attachment: string | null
  backupEligible: boolean
  backupState: boolean
  prfFirst: number | null
  prfSecond: number | null
  transports?: string[] | null
}

const SALT_A = Array.from({ length: 32 }, (_, i) => i + 1)
const SALT_B = Array.from({ length: 32 }, (_, i) => 255 - i)

async function createAndGet(page: Page, hints: string[] | undefined) {
  return page.evaluate(
    async ({ saltA, saltB, hints }) => {
      const first = new Uint8Array(saltA)
      const second = new Uint8Array(saltB)
      const flagsOf = (authData: ArrayBuffer) => {
        const flags = new Uint8Array(authData)[32]!
        return { backupEligible: (flags & 0x08) !== 0, backupState: (flags & 0x10) !== 0 }
      }
      const prfLengths = (credential: PublicKeyCredential) => {
        const prf = (
          credential.getClientExtensionResults() as {
            prf?: { results?: Record<string, ArrayBuffer> }
          }
        ).prf
        return {
          prfFirst: prf?.results?.first ? prf.results.first.byteLength : null,
          prfSecond: prf?.results?.second ? prf.results.second.byteLength : null,
        }
      }
      const created = (await navigator.credentials.create({
        publicKey: {
          rp: { id: location.hostname, name: "preflight" },
          user: { id: crypto.getRandomValues(new Uint8Array(16)), name: "p", displayName: "p" },
          challenge: crypto.getRandomValues(new Uint8Array(32)),
          pubKeyCredParams: [{ type: "public-key", alg: -7 }],
          authenticatorSelection: {
            residentKey: "required",
            requireResidentKey: true,
            userVerification: "required",
          },
          attestation: "none",
          extensions: { prf: { eval: { first, second } } } as AuthenticationExtensionsClientInputs,
          ...(hints ? { hints } : {}),
        } as PublicKeyCredentialCreationOptions,
      })) as PublicKeyCredential
      const attestation = created.response as AuthenticatorAttestationResponse
      const createObserved: Observed = {
        attachment: created.authenticatorAttachment,
        transports:
          typeof attestation.getTransports === "function" ? attestation.getTransports() : null,
        ...flagsOf(attestation.getAuthenticatorData()),
        ...prfLengths(created),
      }
      const asserted = (await navigator.credentials.get({
        publicKey: {
          rpId: location.hostname,
          challenge: crypto.getRandomValues(new Uint8Array(32)),
          userVerification: "required",
          allowCredentials: [{ type: "public-key", id: created.rawId }],
          extensions: { prf: { eval: { first, second } } } as AuthenticationExtensionsClientInputs,
          ...(hints ? { hints } : {}),
        } as PublicKeyCredentialRequestOptions,
      })) as PublicKeyCredential
      const assertion = asserted.response as AuthenticatorAssertionResponse
      const getObserved: Observed = {
        attachment: asserted.authenticatorAttachment,
        ...flagsOf(assertion.authenticatorData),
        ...prfLengths(asserted),
      }
      return { create: createObserved, get: getObserved }
    },
    { saltA: SALT_A, saltB: SALT_B, hints },
  )
}

for (const [posture, attachment] of [
  ["laptop", "cross-platform"],
  ["phone", "platform"],
  ["laptop-local", "platform"],
] as [AuthenticatorPosture, string][]) {
  test(`a ${posture} virtual authenticator reports ${attachment}, backup flags and PRF`, async ({
    context,
    page,
  }) => {
    await addVirtualAuthenticator(context, page, posture)
    await page.goto("/claim")
    const observed = await createAndGet(page, undefined)
    const backedUp = posture !== "laptop"
    for (const ceremony of [observed.create, observed.get]) {
      expect(ceremony.attachment).toBe(attachment)
      expect(ceremony.backupEligible).toBe(backedUp)
      expect(ceremony.backupState).toBe(backedUp)
    }
    expect(observed.create.transports).toEqual(posture === "laptop" ? ["usb"] : ["internal"])
    expect(observed.get.prfFirst).toBe(32)
    expect(observed.get.prfSecond).toBe(32)
    for (const n of [observed.create.prfFirst, observed.create.prfSecond]) {
      expect(n === null || n === 32).toBe(true)
    }
    expect(observed.create.prfFirst === null).toBe(observed.create.prfSecond === null)
  })
}

test("the page freezes the browser's own passkey functions before any script, and they still work", async ({
  context,
  page,
}) => {
  await addVirtualAuthenticator(context, page, "phone")
  await page.goto("/claim")
  const observed = await page.evaluate((key) => {
    const describe = (container: object, name: string) => {
      const desc = Object.getOwnPropertyDescriptor(container, name)
      return (
        desc && {
          writable: desc.writable,
          configurable: desc.configurable,
          isFunction: typeof desc.value === "function",
        }
      )
    }
    return {
      record: (globalThis as Record<string, unknown>)[key],
      create: describe(navigator.credentials, "create"),
      get: describe(navigator.credentials, "get"),
      statics: [
        "isUserVerifyingPlatformAuthenticatorAvailable",
        "isConditionalMediationAvailable",
        "getClientCapabilities",
      ].map((name) => describe(PublicKeyCredential, name)),
    }
  }, NATIVE_LOCK_KEY)
  const frozen = { writable: false, configurable: false, isFunction: true }
  expect(observed.record).toEqual({
    create: "applied",
    get: "applied",
    isUserVerifyingPlatformAuthenticatorAvailable: "applied",
    isConditionalMediationAvailable: "applied",
    getClientCapabilities: "applied",
  })
  expect(observed.create).toEqual(frozen)
  expect(observed.get).toEqual(frozen)
  for (const desc of observed.statics) expect(desc).toEqual(frozen)
  const ceremonies = await createAndGet(page, undefined)
  expect(ceremonies.create.attachment).toBe("platform")
  expect(ceremonies.get.prfFirst).toBe(32)
})

test("a usb virtual authenticator completes a hinted ceremony", async ({ context, page }) => {
  test.setTimeout(60_000)
  await addVirtualAuthenticator(context, page, "laptop")
  await page.goto("/claim")
  const observed = await createAndGet(page, ["hybrid"])
  expect(observed.create.attachment).toBe("cross-platform")
  expect(observed.get.prfFirst).toBe(32)
})
