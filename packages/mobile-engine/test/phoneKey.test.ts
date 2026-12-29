// The phone key's answer (`src/app/phoneKey.ts`) against the account's checks the wallet runs in
// TypeScript. `pnpm test:phone-key-parity` runs the same fixture through the Noir account, Oxide's
// circuit and OxideAccount on L1.
import { readFileSync } from "node:fs"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { WalletError } from "@obsidion/core/errors"
import { deriveBootstrapKey, openMasterKey, toWebAuthnAuthArg } from "@obsidion/front-core"
import { bytesToBase64Url, hexToBytes } from "@obsidion/passkey-web"
import {
  BackupCredentialIdLengthError,
  predictAccountAddressLocally,
  verifyWebAuthnUserOpSignature,
} from "@obsidion/sdk"
// The page's `Buffer`: the npm package, which lacks encodings that Node's has.
import { Buffer as PageBuffer } from "buffer/"
import {
  bytesToHex,
  concat,
  encodeAbiParameters,
  numberToHex,
  parseAbiParameters,
  type Hex,
} from "viem"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import {
  accountPhoneKey,
  accountSigner,
  phoneKeyAnswer,
  phoneKeyCreation,
  phoneKeyFree,
  phoneKeysFor,
  phoneKeySlot,
  readyPhoneKey,
  sealSecondKey,
  signerFor,
} from "../src/app/phoneKey"
import type { PaymentEvent } from "../src/app/paymentStage"
import { phoneKeyUnavailable, type PhoneKeyHost } from "../src/platform/host"
import type { PhoneKeyState } from "../src/protocol"
import { passkeySigner } from "../src/app/signer"

/** Answers a software P-256 key made, as the app's phone key gives them: each signature is DER. */
interface Fixture {
  /** The key's x‖y. */
  pubkey: string
  vectors: {
    rpId: string
    challenge: string
    authenticatorData: string
    clientDataJSON: string
    signatures: { lowS: string; highS: string }
  }[]
}

const fixture = JSON.parse(
  readFileSync(new URL("fixtures/phoneKeyAnswers.json", import.meta.url), "utf8"),
) as Fixture
const pubkey = hexToBytes(fixture.pubkey)
const key = { qx: bytesToHex(pubkey.subarray(0, 32)), qy: bytesToHex(pubkey.subarray(32)) }

const WEBAUTHN_AUTH = parseAbiParameters(
  "bytes32 r, bytes32 s, uint256 challengeIndex, uint256 typeIndex, bytes authenticatorData, string clientDataJSON",
)
const P256_HALF_N = 0x7fffffff800000007fffffffffffffffde737d56d38bcf4279dce5617e3192a8n

/** A user operation's signature as `OxideAccount` decodes it: the key's index, then the answer. */
function userOpSignature(
  index: number,
  signed: { signature: Uint8Array; authenticatorData: Uint8Array; clientDataJSON: Uint8Array },
  fold = true,
): Hex {
  const clientDataJSON = new TextDecoder().decode(signed.clientDataJSON)
  const webauthn = {
    authenticatorData: bytesToHex(signed.authenticatorData),
    clientDataJSON,
    challengeIndex: clientDataJSON.indexOf('"challenge":'),
    typeIndex: clientDataJSON.indexOf('"type":'),
  }
  // front-core's account signers map an answer through `toWebAuthnAuthArg`, which folds S again.
  const auth = fold
    ? toWebAuthnAuthArg({ signature: bytesToHex(signed.signature), webauthn })
    : {
        r: bytesToHex(signed.signature.subarray(0, 32)),
        s: bytesToHex(signed.signature.subarray(32)),
        challengeIndex: BigInt(webauthn.challengeIndex),
        typeIndex: BigInt(webauthn.typeIndex),
        authenticatorData: webauthn.authenticatorData,
        clientDataJSON,
      }
  return concat([
    numberToHex(index, { size: 32 }),
    encodeAbiParameters(WEBAUTHN_AUTH, [
      auth.r,
      auth.s,
      auth.challengeIndex,
      auth.typeIndex,
      auth.authenticatorData,
      auth.clientDataJSON,
    ]),
  ])
}

/** A DER signature's r‖s as it is, high S included. */
function rawSignature(der: Uint8Array): Uint8Array {
  const read = (at: number) => {
    const bytes = der.subarray(at + 2, at + 2 + der[at + 1]!)
    const word = new Uint8Array(32)
    word.set(bytes.subarray(Math.max(0, bytes.length - 32)), 32 - Math.min(32, bytes.length))
    return { word, end: at + 2 + der[at + 1]! }
  }
  const r = read(2)
  return new Uint8Array([...r.word, ...read(r.end).word])
}

describe("phone key answer", () => {
  it("is the bytes the app's phone key signs", async () => {
    for (const vector of fixture.vectors) {
      const answer = await phoneKeyAnswer(hexToBytes(vector.challenge), vector.rpId)
      expect(bytesToHex(answer.authenticatorData)).toBe(`0x${vector.authenticatorData}`)
      expect(bytesToHex(answer.clientDataJSON)).toBe(`0x${vector.clientDataJSON}`)
    }
  })

  it("puts the challenge and the flags where the L2 account and Oxide read them", async () => {
    for (const vector of fixture.vectors) {
      const { authenticatorData, clientDataJSON } = await phoneKeyAnswer(
        hexToBytes(vector.challenge),
        vector.rpId,
      )
      const text = new TextDecoder().decode(clientDataJSON)
      const challenge = PageBuffer.from(vector.challenge, "hex").toString("base64")
      const base64url = challenge.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
      expect(text.slice(0, 36)).toBe('{"type":"webauthn.get","challenge":"')
      expect(text.slice(36, 80)).toBe(`${base64url}"`)
      expect(clientDataJSON.length).toBeLessThanOrEqual(319)
      expect(authenticatorData.length).toBe(37)
      expect(authenticatorData[32]).toBe(0x05)
    }
  })
})

describe("the account's signer over a phone key's answer", () => {
  // Node's own would hide a call that the page's `Buffer` cannot answer.
  beforeAll(() => vi.stubGlobal("Buffer", PageBuffer))
  afterAll(() => vi.unstubAllGlobals())

  const signed = (vector: Fixture["vectors"][number], signature: string) =>
    passkeySigner(
      async () => ({
        authenticatorData: vector.authenticatorData,
        clientDataJSON: vector.clientDataJSON,
        signature,
      }),
      pubkey,
      () => {},
    )(Buffer.from(vector.challenge, "hex"))

  it("gives a signature OxideAccount takes at either key's index, high S folded", async () => {
    for (const vector of fixture.vectors) {
      for (const signature of [vector.signatures.lowS, vector.signatures.highS]) {
        const answer = await signed(vector, signature)
        expect(BigInt(bytesToHex(answer.signature.subarray(32)))).toBeLessThanOrEqual(P256_HALF_N)
        for (const index of [0, 1]) {
          const check = verifyWebAuthnUserOpSignature(
            userOpSignature(index, answer),
            key,
            `0x${vector.challenge}`,
          )
          expect(check).toEqual({ valid: true, keyIndex: BigInt(index) })
        }
      }
    }
  })

  it("is refused unfolded, and over another hash", async () => {
    const [vector] = fixture.vectors
    const highS = hexToBytes(vector!.signatures.highS)
    const unfolded = {
      signature: rawSignature(highS),
      authenticatorData: hexToBytes(vector!.authenticatorData),
      clientDataJSON: hexToBytes(vector!.clientDataJSON),
    }
    expect(BigInt(bytesToHex(unfolded.signature.subarray(32)))).toBeGreaterThan(P256_HALF_N)
    expect(
      verifyWebAuthnUserOpSignature(
        userOpSignature(0, unfolded, false),
        key,
        `0x${vector!.challenge}`,
      ),
    ).toMatchObject({ valid: false, keyIndex: 0n })
    const answer = await signed(vector!, vector!.signatures.lowS)
    const other = hexToBytes(vector!.challenge)
    other[31]! ^= 1
    expect(
      verifyWebAuthnUserOpSignature(userOpSignature(0, answer), key, bytesToHex(other)),
    ).toMatchObject({ valid: false })
  })
})

describe("a sign-up's phone key", () => {
  const FACTORY = "0x00000000000000000000000000000000000f4c70"
  const page = {
    chain: { oxideEnv: { read: () => Promise.resolve({ env: { factory: FACTORY } }) } },
    platform: { passkey: { base64Url: bytesToBase64Url } },
  } as never
  const made = {
    credentialId: bytesToBase64Url(new Uint8Array(16).fill(7)),
    pubkey: fixture.pubkey,
    secret: "5a".repeat(32),
  }

  it("seals the master key to the phone key's secret, for the account's L1 owner", async () => {
    const msk = new Fr(0x1234n)
    const second = await sealSecondKey(
      page,
      msk,
      phoneKeyCreation(made),
      new AbortController().signal,
    )
    expect(second).toMatchObject({
      pubkeyHex: fixture.pubkey,
      credentialId: `0x${"07".repeat(16)}`,
      pointer: expect.stringMatching(/^0x[0-9a-f]+$/) as string,
    })
    const opened = await openMasterKey({
      envelope: hexToBytes(second.envelope.slice(2)),
      prf: { first: hexToBytes(made.secret) },
      account: predictAccountAddressLocally(FACTORY, deriveBootstrapKey(msk).address),
      credentialId: made.credentialId,
    })
    expect(bytesToHex(opened)).toBe(msk.toString())
  })

  it("is refused with a credential id the registration could not install", async () => {
    const long = { ...made, credentialId: bytesToBase64Url(new Uint8Array(1024)) }
    await expect(
      sealSecondKey(page, new Fr(1n), phoneKeyCreation(long), new AbortController().signal),
    ).rejects.toBeInstanceOf(BackupCredentialIdLengthError)
  })
})

describe("the key that signs on this phone", () => {
  const PASSKEY = { pubkey: "ab".repeat(64), sign: undefined }
  const SLOT = "ab".repeat(16)
  const OTHER = "cd".repeat(16)
  const host = (state: PhoneKeyState | Promise<never>): PhoneKeyHost => ({
    forget: () => Promise.resolve(),
    state: () => (state instanceof Promise ? state : Promise.resolve(state)),
    make: () => Promise.resolve(undefined),
    sign: () => Promise.resolve(undefined),
  })
  /** The account in `slot`'s phone key on `phone`. */
  const at = (phone: PhoneKeyHost, slot = SLOT) => ({ host: phone, slot })

  it("is the phone key for an account that lists it, and the passkey for one that doesn't", async () => {
    const phone = await readyPhoneKey(at(host({ state: "ready", pubkey: "CD".repeat(64) })), [
      "ab".repeat(64),
      "cd".repeat(64),
    ])
    expect(signerFor(["ab".repeat(64), "cd".repeat(64)], phone, PASSKEY)).toBe(phone)
    expect(signerFor(["ab".repeat(64)], phone, PASSKEY)).toBe(PASSKEY)
  })

  it("is the passkey once Face ID changed, with no phone key, and when the phone can't say", async () => {
    const keys = ["ab".repeat(64), "cd".repeat(64)]
    for (const read of [
      host({ state: "invalidated", pubkey: "cd".repeat(64) }),
      host({ state: "none" }),
      host(Promise.reject(new Error("no answer"))),
      undefined,
    ]) {
      expect(signerFor(keys, await readyPhoneKey(read && at(read), keys), PASSKEY)).toBe(PASSKEY)
    }
  })

  it("asks the passkey for the next signature once Face ID changed with the account open", async () => {
    const [vector] = fixture.vectors
    let read: PhoneKeyState = { state: "ready", pubkey: fixture.pubkey }
    const phone = {
      ...host(read),
      state: () => Promise.resolve(read),
      sign: () =>
        Promise.resolve({
          authenticatorData: vector!.authenticatorData,
          clientDataJSON: vector!.clientDataJSON,
          signature: vector!.signatures.lowS,
        }),
    }
    const signer = accountSigner(["ab".repeat(64), fixture.pubkey], PASSKEY, at(phone), () => {})
    const challenge = Buffer.from(vector!.challenge, "hex")
    expect(Buffer.concat(await signer.getPubkeys()).toString("hex")).toBe(fixture.pubkey)
    await expect(signer.signChallenge(challenge)).resolves.toBeDefined()
    read = { state: "invalidated", pubkey: fixture.pubkey }
    expect(Buffer.concat(await signer.getPubkeys()).toString("hex")).toBe("ab".repeat(64))
    // The passkey's signer, which has no app to ask here.
    await expect(signer.signChallenge(challenge)).rejects.toMatchObject({ code: "tx.failed" })
  })

  it("asks the passkey in the same payment while the phone can't approve the phone key", async () => {
    const [vector] = fixture.vectors
    const passkey = {
      pubkey: fixture.pubkey,
      sign: () =>
        Promise.resolve({
          authenticatorData: vector!.authenticatorData,
          clientDataJSON: vector!.clientDataJSON,
          signature: vector!.signatures.lowS,
        }),
    }
    const phone = {
      ...host({ state: "ready", pubkey: "cd".repeat(64) }),
      sign: () => Promise.reject(phoneKeyUnavailable()),
    }
    const heard: PaymentEvent[] = []
    const signer = accountSigner([fixture.pubkey, "cd".repeat(64)], passkey, at(phone), (event) =>
      heard.push(event),
    )
    const witness = await signer.createAuthWit(Fr.fromHexString(vector!.challenge))
    expect(
      Buffer.concat(witness.witness.slice(0, 64).map((f) => f.toBuffer().subarray(31))),
    ).toEqual(Buffer.from(fixture.pubkey, "hex"))
    expect(heard).toEqual([
      { kind: "asked", phoneKey: true },
      { kind: "asked" },
      { kind: "signed" },
    ])
  })

  it("reports the passkey while a key's add runs, and still pays with the phone key", async () => {
    const [vector] = fixture.vectors
    const passkey = { pubkey: "ab".repeat(64), sign: vi.fn() }
    const phone = {
      ...host({ state: "ready", pubkey: fixture.pubkey }),
      sign: () =>
        Promise.resolve({
          authenticatorData: vector!.authenticatorData,
          clientDataJSON: vector!.clientDataJSON,
          signature: vector!.signatures.lowS,
        }),
    }
    let adding = true
    const signer = accountSigner(
      ["ab".repeat(64), fixture.pubkey],
      passkey,
      at(phone),
      () => {},
      () => adding,
    )

    expect(Buffer.concat(await signer.getPubkeys()).toString("hex")).toBe("ab".repeat(64))
    const witness = await signer.createAuthWit(Fr.fromHexString(vector!.challenge))
    expect(
      Buffer.concat(witness.witness.slice(0, 64).map((f) => f.toBuffer().subarray(31))),
    ).toEqual(Buffer.from(fixture.pubkey, "hex"))
    expect(passkey.sign).not.toHaveBeenCalled()
    // The passkey's signer, which has no app to ask here.
    await expect(signer.signChallenge(Buffer.from(vector!.challenge, "hex"))).rejects.toBeDefined()
    expect(passkey.sign).toHaveBeenCalledOnce()

    adding = false
    expect(Buffer.concat(await signer.getPubkeys()).toString("hex")).toBe(fixture.pubkey)
    await expect(signer.signChallenge(Buffer.from(vector!.challenge, "hex"))).resolves.toBeDefined()
    expect(passkey.sign).toHaveBeenCalledOnce()
  })

  it.each([
    { name: "a closed prompt", sign: () => Promise.resolve(undefined) },
    { name: "a failed check", sign: () => Promise.reject(new Error("the check failed")) },
    {
      name: "another invariant",
      sign: () => Promise.reject(new WalletError("invariant", "the app read no phone key")),
    },
  ])("asks no passkey after $name on the phone key", async ({ sign }) => {
    const passkey = { pubkey: fixture.pubkey, sign: vi.fn() }
    const phone = { ...host({ state: "ready", pubkey: "cd".repeat(64) }), sign }
    const signer = accountSigner([fixture.pubkey, "cd".repeat(64)], passkey, at(phone), () => {})
    const challenge = Fr.fromHexString(fixture.vectors[0]!.challenge)
    await expect(signer.createAuthWit(challenge)).rejects.toBeInstanceOf(Error)
    expect(passkey.sign).not.toHaveBeenCalled()
  })

  it("reads no phone key for an account with one key", async () => {
    const state = vi.fn(() =>
      Promise.resolve<PhoneKeyState>({ state: "ready", pubkey: "cd".repeat(64) }),
    )
    const signer = accountSigner(
      ["ab".repeat(64)],
      PASSKEY,
      at({ ...host({ state: "none" }), state }),
      () => {},
    )
    expect(Buffer.concat(await signer.getPubkeys()).toString("hex")).toBe("ab".repeat(64))
    expect(state).not.toHaveBeenCalled()
  })

  it("signs with each account's own key, from its slot, while two sit on the phone", async () => {
    const [A, B] = ["a1".repeat(64), "b2".repeat(64)]
    const keys: Record<string, PhoneKeyState> = {
      [SLOT]: { state: "ready", pubkey: A },
      [OTHER]: { state: "ready", pubkey: B },
    }
    const asked: string[] = []
    const phone = {
      ...host({ state: "none" }),
      state: (slot: string) => Promise.resolve(keys[slot] ?? { state: "none" as const }),
      sign: (slot: string) => (asked.push(slot), Promise.resolve(undefined)),
    }
    const first = accountSigner(["ab".repeat(64), A], PASSKEY, at(phone), () => {})
    const second = accountSigner(["ab".repeat(64), B], PASSKEY, at(phone, OTHER), () => {})
    expect(Buffer.concat(await first.getPubkeys()).toString("hex")).toBe(A)
    expect(Buffer.concat(await second.getPubkeys()).toString("hex")).toBe(B)
    const challenge = Fr.fromHexString(fixture.vectors[0]!.challenge)
    await expect(first.createAuthWit(challenge)).rejects.toBeInstanceOf(Error)
    await expect(second.createAuthWit(challenge)).rejects.toBeInstanceOf(Error)
    expect(asked).toEqual([SLOT, OTHER])
  })

  it("signs with the key from before slots for the account that lists it", async () => {
    const asked: string[] = []
    const phone = {
      ...host({ state: "none" }),
      state: (slot: string) =>
        Promise.resolve<PhoneKeyState>(
          slot === "" ? { state: "ready", pubkey: "cd".repeat(64) } : { state: "none" },
        ),
      sign: (slot: string) => (asked.push(slot), Promise.resolve(undefined)),
    }
    const signer = accountSigner(["ab".repeat(64), "cd".repeat(64)], PASSKEY, at(phone), () => {})
    expect(Buffer.concat(await signer.getPubkeys()).toString("hex")).toBe("cd".repeat(64))
    await expect(
      signer.createAuthWit(Fr.fromHexString(fixture.vectors[0]!.challenge)),
    ).rejects.toBeInstanceOf(Error)
    expect(asked).toEqual([""])
  })

  it("signs with the passkey on both accounts once a Face ID change stopped both keys", async () => {
    const [A, B] = ["a1".repeat(64), "b2".repeat(64)]
    const keys: Record<string, PhoneKeyState> = {
      [SLOT]: { state: "invalidated", pubkey: A },
      [OTHER]: { state: "invalidated", pubkey: B },
    }
    const phone = {
      ...host({ state: "none" }),
      state: (slot: string) => Promise.resolve(keys[slot] ?? { state: "none" as const }),
    }
    for (const [key, slot] of [
      [A, SLOT],
      [B, OTHER],
    ] as const) {
      const signer = accountSigner(["ab".repeat(64), key], PASSKEY, at(phone, slot), () => {})
      expect(Buffer.concat(await signer.getPubkeys()).toString("hex")).toBe("ab".repeat(64))
    }
  })
})

describe("each account's phone key, in its own slot", () => {
  const first = new Fr(0x1234n)
  const second = new Fr(0x5678n)
  const A = "a1".repeat(64)
  const B = "b2".repeat(64)
  const OLD = "c3".repeat(64)
  /** A phone whose slots hold `slots`' keys, and whose reads fail once `unread`. */
  const phone = (slots: Record<string, PhoneKeyState>, unread = false): PhoneKeyHost => ({
    forget: () => Promise.resolve(),
    make: () => Promise.resolve(undefined),
    sign: () => Promise.resolve(undefined),
    state: (slot) =>
      unread
        ? Promise.reject(new Error("no answer"))
        : Promise.resolve(slots[slot] ?? { state: "none" }),
  })
  const key = (pubkey: string, state: PhoneKeyState["state"] = "ready"): PhoneKeyState => ({
    state,
    credentialId: "id",
    pubkey,
  })

  it("names each account's slot by its master key, and tells nothing of it", async () => {
    const slot = await phoneKeySlot(first)
    expect(slot).toMatch(/^[0-9a-f]{32}$/)
    expect(await phoneKeySlot(new Fr(0x1234n))).toBe(slot)
    expect(await phoneKeySlot(second)).not.toBe(slot)
    expect(first.toString()).not.toContain(slot)
  })

  it("gives two accounts on one phone a key each, from their own slots", async () => {
    const [a, b] = [await phoneKeySlot(first), await phoneKeySlot(second)]
    const host = phone({ [a]: key(A), [b]: key(B) })
    expect(await accountPhoneKey(host, a, ["00", A])).toMatchObject({ slot: a, pubkey: A })
    expect(await accountPhoneKey(host, b, ["00", B])).toMatchObject({ slot: b, pubkey: B })
    expect(await phoneKeyFree(host, a, ["00", A])).toBe(false)
    expect(await phoneKeyFree(host, b, ["00", B])).toBe(false)
  })

  it("lets an account make a key while another account's sits in its slot", async () => {
    const [a, b] = [await phoneKeySlot(first), await phoneKeySlot(second)]
    const host = phone({ [a]: key(A) })
    expect(await accountPhoneKey(host, b, ["00"])).toEqual({ slot: b, state: "none" })
    expect(await phoneKeyFree(host, b, ["00"])).toBe(true)
  })

  it("lets both accounts make a key again once a Face ID change stopped both", async () => {
    const [a, b] = [await phoneKeySlot(first), await phoneKeySlot(second)]
    const host = phone({ [a]: key(A, "invalidated"), [b]: key(B, "invalidated") })
    expect(await accountPhoneKey(host, a, ["00", A])).toMatchObject({ state: "invalidated" })
    expect(await accountPhoneKey(host, b, ["00", B])).toMatchObject({ state: "invalidated" })
    expect(await phoneKeyFree(host, a, ["00", A])).toBe(true)
    expect(await phoneKeyFree(host, b, ["00", B])).toBe(true)
  })

  it("keeps a key its account lists while Face ID can't approve it now", async () => {
    const a = await phoneKeySlot(first)
    expect(await phoneKeyFree(phone({ [a]: key(A, "unavailable") }), a, ["00", A])).toBe(false)
  })

  it("lets an account replace a key in its slot that it doesn't list", async () => {
    const a = await phoneKeySlot(first)
    expect(await phoneKeyFree(phone({ [a]: key(A) }), a, ["00"])).toBe(true)
  })

  it("keeps a key in its slot that the account's running add holds, until the add ends", async () => {
    const a = await phoneKeySlot(first)
    const host = phone({ [a]: key(A) })
    expect(await phoneKeyFree(host, a, ["00"], "id")).toBe(false)
    expect(await phoneKeyFree(host, a, ["00"], "another")).toBe(true)
    expect(await phoneKeyFree(host, a, ["00"], undefined)).toBe(true)
  })

  it("signs with the key from before slots for the account that lists it, and no other", async () => {
    const [a, b] = [await phoneKeySlot(first), await phoneKeySlot(second)]
    const host = phone({ "": key(OLD) })
    expect(await accountPhoneKey(host, a, ["00", OLD])).toMatchObject({ slot: "", pubkey: OLD })
    expect(await phoneKeyFree(host, a, ["00", OLD])).toBe(false)
    expect(await accountPhoneKey(host, b, ["00"])).toEqual({ slot: b, state: "none" })
    expect(await phoneKeyFree(host, b, ["00"])).toBe(true)
  })

  it("says nothing while the phone can't read its keys", async () => {
    const a = await phoneKeySlot(first)
    expect(await accountPhoneKey(phone({}, true), a, ["00"])).toBeUndefined()
    expect(await phoneKeyFree(phone({}, true), a, ["00"])).toBe(false)
    expect(await phoneKeyFree(undefined, a, ["00"])).toBe(false)
  })

  it("says nothing of a two-key account while the phone can't read the key from before slots", async () => {
    const a = await phoneKeySlot(first)
    const host: PhoneKeyHost = {
      ...phone({}),
      state: (slot) =>
        slot ? Promise.resolve({ state: "none" }) : Promise.reject(new Error("no answer")),
    }
    expect(await accountPhoneKey(host, a, ["00", OLD])).toBeUndefined()
    expect(await phoneKeyFree(host, a, ["00", OLD])).toBe(false)
    // A sign-up or a one-key account lists no key the empty slot could hold.
    expect(await phoneKeyFree(host, a, [])).toBe(true)
    expect(await phoneKeyFree(host, a, ["00"])).toBe(true)
  })

  it("reads the keys a sign-in's master keys may list: their slots', and the one from before slots", async () => {
    const [a, b] = [await phoneKeySlot(first), await phoneKeySlot(second)]
    const host = phone({ [a]: key(A), [b]: key(B), "": key(OLD) })
    expect(await phoneKeysFor(host, [first])).toEqual([A, OLD])
    expect(await phoneKeysFor(host, [first, second])).toEqual([A, B, OLD])
    expect(await phoneKeysFor(undefined, [first])).toEqual([])
  })
})
