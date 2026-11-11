import { Network } from "@obsidion/core/constants"
import {
  BrowserPasskeyCeremony,
  DEFAULT_CEREMONY_TIMING,
  type DevicePosture,
  type PasskeyCreationOptions,
  type PasskeyHint,
  type WebAuthnCredentials,
  bytesToBase64Url,
  currentPhoneReach,
  isPasskeyCancelled,
  runPasskeyAssertion,
  runPasskeyCreation,
} from "@obsidion/passkey-web"
import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  type VirtualPasskey,
  type VirtualPasskeyAnswer,
  type VirtualPasskeyPrompt,
  openVirtualPasskey,
} from "../../../src/platform/auth/virtualPasskey"
import { makeWebauthnSignFn } from "../../../src/platform/auth/webauthnSigning"

const ORIGIN = "http://localhost:5173"
const RP = { rpId: "localhost", rpName: "zk.money" }

const open = (origin = ORIGIN) =>
  openVirtualPasskey(Network.SANDBOX, { search: "?virtualPasskey", origin })!

/** Answers each request the sheet shows with what `pick` says, as a click on it would. */
function answerSheet(
  passkey: VirtualPasskey,
  pick: (prompt: VirtualPasskeyPrompt) => VirtualPasskeyAnswer | "cancel" | undefined,
) {
  passkey.prompt.subscribe(() => {
    const prompt = passkey.prompt.get()
    if (!prompt) return
    const answer = pick(prompt)
    if (answer === "cancel") passkey.cancel()
    else if (answer) passkey.approve(answer)
  })
}

/** Continue on what the sheet opened on, or on `over`; a sign-in picks its first passkey. */
const continueOn =
  (over: Partial<VirtualPasskeyAnswer> = {}) =>
  (prompt: VirtualPasskeyPrompt): VirtualPasskeyAnswer =>
    prompt.kind === "create"
      ? { route: prompt.route, provider: prompt.provider, ...over }
      : { route: prompt.choices[0]!.route, credentialId: prompt.choices[0]!.credentialId, ...over }

const ceremonyOver = (passkey: VirtualPasskey) =>
  new BrowserPasskeyCeremony(
    { ...DEFAULT_CEREMONY_TIMING, focusWaitMs: 0 },
    undefined,
    passkey.credentials,
  )

function signUp(
  passkey: VirtualPasskey,
  posture: DevicePosture = "laptop",
  extra: Partial<PasskeyCreationOptions> = {},
) {
  return runPasskeyCreation(ceremonyOver(passkey), {
    posture,
    ...RP,
    userName: "@alice",
    challengeForChained: () => crypto.getRandomValues(new Uint8Array(32)),
    ...extra,
  })
}

const challenge = () => crypto.getRandomValues(new Uint8Array(32))

beforeEach(() => localStorage.clear())

describe("virtual passkey", () => {
  it.each([
    {
      name: "a laptop's phone",
      posture: "laptop",
      over: {},
      attachment: "cross-platform",
      key: false,
    },
    {
      name: "a phone's own manager",
      posture: "phone",
      over: {},
      attachment: "platform",
      key: false,
    },
    {
      name: "a laptop's security key",
      posture: "laptop",
      over: { route: "security-key" },
      attachment: "cross-platform",
      key: true,
    },
    {
      name: "a laptop's Google Password Manager",
      posture: "laptop",
      over: { route: "client-device", provider: "gpm" },
      local: { managers: ["gpm", "1password", "proton"] },
      attachment: "platform",
      key: false,
    },
  ] as const)(
    "passes the creation rules for $name",
    async ({ posture, over, attachment, key, ...rest }) => {
      const passkey = open()
      answerSheet(passkey, continueOn(over))
      const local = "local" in rest ? { localCreation: rest.local } : {}
      const created = await signUp(passkey, posture, local)
      expect(created.created.authenticatorAttachment).toBe(attachment)
      expect(created.securityKey).toBe(key)
      expect(created.backupEligible).toBe(!key)
      expect(created.prfOutput).toHaveLength(32)
    },
  )

  it("tells a laptop it reaches a phone", async () => {
    expect(await currentPhoneReach("laptop", open().capabilities)).toBe("ok")
  })

  it("signs a challenge the way a send verifies it and the account contract reads it", async () => {
    const passkey = open()
    answerSheet(passkey, continueOn())
    const { created } = await signUp(passkey)
    const message = challenge()
    const sign = makeWebauthnSignFn(
      ceremonyOver(passkey),
      RP.rpId,
      created.credentialId,
      created.pubkey,
    )
    const signed = await sign(Buffer.from(message))
    // The contract reads the challenge at this offset of the client data.
    expect(new TextDecoder().decode(signed.clientDataJSON.subarray(36, 79))).toBe(
      bytesToBase64Url(message),
    )
  })

  it("attests the key it signs with, for a browser that parses nothing", async () => {
    const passkey = open()
    answerSheet(passkey, continueOn())
    const attestationOnly: WebAuthnCredentials = {
      get: (options) => passkey.credentials.get(options),
      create: async (options) => {
        const made = (await passkey.credentials.create(options)) as PublicKeyCredential
        const { clientDataJSON, attestationObject } =
          made.response as AuthenticatorAttestationResponse
        return { ...made, response: { clientDataJSON, attestationObject } } as Credential
      },
    }
    const { created } = await runPasskeyCreation(
      new BrowserPasskeyCeremony(
        { ...DEFAULT_CEREMONY_TIMING, focusWaitMs: 0 },
        undefined,
        attestationOnly,
      ),
      { posture: "laptop", ...RP, userName: "@alice", challengeForChained: challenge },
    )
    const sign = makeWebauthnSignFn(
      ceremonyOver(passkey),
      RP.rpId,
      created.credentialId,
      created.pubkey,
    )
    await expect(sign(Buffer.from(challenge()))).resolves.toBeDefined()
  })

  it("offers the passkeys a request allows, newest first, and answers with the one picked", async () => {
    const elsewhere = open("http://wallet.localhost:5173")
    answerSheet(elsewhere, continueOn())
    await runPasskeyCreation(ceremonyOver(elsewhere), {
      posture: "laptop",
      rpId: "wallet.localhost",
      rpName: "zk.money",
      userName: "@carol",
      challengeForChained: challenge,
    })

    const passkey = open()
    answerSheet(passkey, continueOn())
    const alice = await signUp(passkey)
    const bob = await signUp(passkey, "laptop", { userName: "@bob" })

    const offered: string[][] = []
    const picking = open()
    answerSheet(picking, (prompt) => {
      if (prompt.kind !== "get") return undefined
      offered.push(prompt.choices.map((c) => c.userName))
      return continueOn({ credentialId: prompt.choices.at(-1)!.credentialId })(prompt)
    })
    const named = await ceremonyOver(picking).assert({
      ...RP,
      challenge: challenge(),
      credentialIds: [bob.created.credentialId],
    })
    const anyOf = await runPasskeyAssertion(ceremonyOver(picking), {
      posture: "laptop",
      ...RP,
      challenge: challenge(),
    })
    expect(offered).toEqual([["@bob"], ["@bob", "@alice"]])
    expect(named.credentialId).toBe(bob.created.credentialId)
    expect(anyOf.credentialId).toBe(alice.created.credentialId)
    expect(anyOf.prfFirst).toEqual(alice.created.prfFirst)
  })

  it.each([
    { made: "the phone", answer: "client-device", attachment: "platform", synced: true },
    { made: "the phone", answer: "hybrid", attachment: "cross-platform", synced: true },
    { made: "security-key", answer: "security-key", attachment: "cross-platform", synced: false },
  ] as const)(
    "signs in over $answer from a passkey made over $made",
    async ({ made, answer, attachment, synced }) => {
      const passkey = open()
      answerSheet(passkey, (prompt) =>
        prompt.kind === "create"
          ? continueOn(made === "security-key" ? { route: made } : {})(prompt)
          : undefined,
      )
      const { created } = await signUp(passkey)

      let routes: readonly PasskeyHint[] = []
      const signing = open()
      answerSheet(signing, (prompt) => {
        if (prompt.kind !== "get") return undefined
        routes = prompt.choices[0]!.routes
        return continueOn({ route: answer })(prompt)
      })
      const signed = await ceremonyOver(signing).assert({
        ...RP,
        challenge: challenge(),
        credentialIds: [created.credentialId],
      })
      expect(routes).toEqual(synced ? ["client-device", "hybrid"] : ["security-key"])
      expect(signed.authenticatorAttachment).toBe(attachment)
      expect(signed.backupEligible).toBe(synced)
    },
  )

  it("opens a sign-in on the request's first hint it can answer", async () => {
    const passkey = open()
    answerSheet(passkey, continueOn())
    await signUp(passkey, "phone")
    let opened: PasskeyHint | undefined
    const signing = open()
    answerSheet(signing, (prompt) => {
      if (prompt.kind !== "get") return undefined
      opened = prompt.choices[0]!.route
      return continueOn()(prompt)
    })
    await ceremonyOver(signing).assert({ ...RP, challenge: challenge(), hints: ["hybrid"] })
    expect(opened).toBe("hybrid")
  })

  it("keeps the passkey across a reload, with the same key material", async () => {
    const first = open()
    answerSheet(first, continueOn())
    const { created } = await signUp(first)

    const reloaded = open()
    answerSheet(reloaded, continueOn())
    const signedIn = await runPasskeyAssertion(ceremonyOver(reloaded), {
      posture: "laptop",
      ...RP,
      challenge: challenge(),
    })
    expect(signedIn.credentialId).toBe(created.credentialId)
    expect(signedIn.prfFirst).toEqual(created.prfFirst)
    expect(signedIn.prfSecond).toEqual(created.prfSecond)
  })

  it("fails a closed, aborted or timed-out request as the browser does, and saves nothing", async () => {
    const closed = open()
    answerSheet(closed, () => "cancel")
    expect(isPasskeyCancelled(await signUp(closed).catch((e: unknown) => e))).toBe(true)
    expect(closed.prompt.get()).toBeUndefined()

    const left = open()
    const controller = new AbortController()
    left.prompt.subscribe(() => {
      if (left.prompt.get()) controller.abort(new DOMException("left the page", "AbortError"))
    })
    const aborted = await signUp(left, "laptop", { signal: controller.signal }).catch(
      (e: unknown) => e,
    )
    expect(isPasskeyCancelled(aborted)).toBe(true)
    expect(left.prompt.get()).toBeUndefined()

    const waited = open()
    const timedOut = await waited.credentials
      .get({ publicKey: { challenge: challenge(), rpId: RP.rpId, timeout: 10 } })
      .catch((e: unknown) => e)
    expect(timedOut).toMatchObject({ name: "NotAllowedError" })
    expect(waited.prompt.get()).toBeUndefined()

    const later = open()
    let choices: readonly unknown[] | undefined
    answerSheet(later, (prompt) => {
      choices = prompt.kind === "get" ? prompt.choices : undefined
      return "cancel"
    })
    const none = await later.credentials
      .get({ publicKey: { challenge: challenge(), rpId: RP.rpId } })
      .catch((e: unknown) => e)
    expect(none).toMatchObject({ name: "NotAllowedError" })
    expect(choices).toEqual([])
  })

  it("ends a sign-in that names no timeout after WebAuthn's default five minutes", async () => {
    const passkey = open()
    answerSheet(passkey, continueOn())
    await signUp(passkey)
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      const signing = open()
      const signed = runPasskeyAssertion(ceremonyOver(signing), {
        posture: "laptop",
        ...RP,
        challenge: challenge(),
      }).catch((e: unknown) => e)
      await vi.advanceTimersByTimeAsync(299_000)
      expect(signing.prompt.get()).toBeDefined()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(isPasskeyCancelled(await signed)).toBe(true)
      expect(signing.prompt.get()).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it("refuses a relying party that is not this origin's", async () => {
    const passkey = open()
    answerSheet(passkey, continueOn())
    const refused = await passkey.credentials
      .create({
        publicKey: {
          challenge: challenge(),
          rp: { id: "auth.zk.money", name: "zk.money" },
          user: { id: new Uint8Array(8), name: "@alice", displayName: "@alice" },
          pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        },
      })
      .catch((e: unknown) => e)
    expect(refused).toMatchObject({ name: "SecurityError" })
  })

  it("turns on with ?virtualPasskey until ?virtualPasskey=off, and never on mainnet", () => {
    const at = (network: Network, search = "") =>
      openVirtualPasskey(network, { search, origin: ORIGIN })
    expect(() => at(Network.MAINNET, "?virtualPasskey")).toThrow(
      expect.objectContaining({ code: "config.invalid" }),
    )
    expect(at(Network.SANDBOX)).toBeUndefined()
    expect(at(Network.SANDBOX, "?virtualPasskey")).toBeDefined()
    expect(at(Network.SANDBOX)).toBeDefined()
    expect(at(Network.SANDBOX, "?virtualPasskey=off")).toBeUndefined()
    expect(at(Network.SANDBOX)).toBeUndefined()
  })
})
