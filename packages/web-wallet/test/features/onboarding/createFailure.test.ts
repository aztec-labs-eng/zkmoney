// @vitest-environment node
// How a failed passkey step of the signup ends: its card, the sheet again, an error, or nothing.
import { testErrors } from "../../support/errors"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  laptopRefused,
  markPasskeyWritten,
  noPrf,
  phoneRequired,
  recordRequestHeld,
  type LaptopCreation,
} from "@obsidion/passkey-web"
import {
  classifyCreateFailure,
  reopenChoiceFor,
  retryChoiceFor,
  type CreateAttempt,
  type CreateRefusal,
} from "@obsidion/wallet-features/flows/onboarding/createFailure"
import { browserHost } from "../../../src/app/browserHost"
import { currentSession } from "../../../src/session/currentSession"
import { onePasswordCreate, otherCreate } from "../../support/passkeyExtensionStubs"
import { testAnalytics } from "../../support/analytics"
import { pageWithPlatformAuthenticator } from "../../support/platformAuthenticator"

const platform = {
  ...browserHost(currentSession(), testAnalytics(), testErrors().report),
  now: () => Date.now(),
}

const WINDOWS: LaptopCreation = {
  local: true,
  os: "windows",
  row: "windowsChrome",
  managers: ["gpm", "1password"],
  withdrawn: [],
}
const onComputer: CreateAttempt = {
  choice: "computer",
  route: "this-device",
  reach: "unknown",
  creation: WINDOWS,
}
const classify = (err: unknown, attempted?: CreateAttempt, fastRefusals = 0) =>
  classifyCreateFailure(platform, err, { attempted, portable: false, fastRefusals })
const closed = () => new DOMException("closed", "NotAllowedError")
/** Refused before any prompt could open: another passkey dialog held the request. */
const refusedAtOnce = () => {
  const refused = closed()
  recordRequestHeld(refused, 200)
  return refused
}

describe("a create the browser closed with nothing made", () => {
  it("re-opens the sheet on the option it ran, and leaves a phone on its button", () => {
    expect(classify(closed(), { ...onComputer, ticketAttemptId: "t1" })).toEqual({
      failure: { kind: "reopen", openOn: "computer", reopened: "unfinished", restart: "t1" },
      fastRefusals: 0,
    })
    expect(classify(closed(), { reach: "unknown" }).failure).toEqual({ kind: "silent" })
  })

  it("says to close other passkey windows, then from the second in a row another browser", () => {
    const first = classify(refusedAtOnce(), onComputer)
    expect(first).toMatchObject({ failure: { reopened: "blocked" }, fastRefusals: 1 })
    const second = classify(refusedAtOnce(), onComputer, first.fastRefusals)
    expect(second).toMatchObject({ failure: { reopened: "blocked-again" }, fastRefusals: 2 })
    expect(classify(closed(), onComputer, 2).fastRefusals).toBe(0)
  })

  it("lands on the card once the passkey was made, whatever its speed", () => {
    const { failure } = classify(markPasskeyWritten(refusedAtOnce()), onComputer)
    expect(failure).toMatchObject({ kind: "refusal", refusal: { leftover: true } })
  })
})

describe("a refusal card", () => {
  const credentials = Object.getOwnPropertyDescriptor(navigator, "credentials")
  const install = (create: unknown) =>
    Object.defineProperty(navigator, "credentials", { value: { create }, configurable: true })
  afterEach(() => {
    if (credentials) Object.defineProperty(navigator, "credentials", credentials)
    else delete (navigator as { credentials?: unknown }).credentials
  })
  const noKey = (manager: "1password" | "gpm") =>
    markPasskeyWritten(noPrf({ localManagers: ["gpm", "1password"], manager }))

  it("leads with the phone for an Apple answer refused here, with what the sheet attempted", () => {
    const err = markPasskeyWritten(laptopRefused("apple", ["gpm"]))
    const { failure } = classify(err, onComputer)
    expect(failure).toMatchObject({
      kind: "refusal",
      toCreate: false,
      refusal: {
        code: "passkey.laptopRefused",
        data: { kind: "apple" },
        choice: "computer",
        leftover: true,
      },
    })
  })

  it("advises Chrome only where the sheet said Chrome could keep the passkey", () => {
    const err = phoneRequired({ providerName: "Windows Hello", ceremony: "create" })
    const tip = { ...onComputer, creation: { ...WINDOWS, chromeTip: "gpm" as const } }
    expect(classify(err, tip).failure).toMatchObject({ refusal: { chromeAdvice: true } })
    expect(classify(err, onComputer).failure).not.toMatchObject({ refusal: { chromeAdvice: true } })
  })

  it("advises 1Password's extension on Windows, worded for the script that answers", () => {
    install(otherCreate())
    expect(classify(noKey("1password"), onComputer).failure).toMatchObject({
      refusal: { extensionAdvice: "install" },
    })
    install(onePasswordCreate())
    const { failure } = classify(noKey("1password"), onComputer)
    expect(failure).toMatchObject({ refusal: { extensionAdvice: "use" } })
    if (failure.kind === "refusal") expect(retryChoiceFor(failure.refusal)).toBe("1password")
    expect(classify(noKey("gpm"), onComputer).failure).toMatchObject({
      refusal: { extensionAdvice: undefined },
    })
    const mac: CreateAttempt = { ...onComputer, creation: { ...WINDOWS, os: "macos" } }
    expect(classify(noKey("1password"), mac).failure).toMatchObject({
      refusal: { extensionAdvice: undefined },
    })
  })

  it("takes an app's built-in browser to its own card, and the create step with it", () => {
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Instagram 300.0",
      configurable: true,
    })
    const err = new DOMException("not supported", "NotSupportedError")
    const portable = classifyCreateFailure(platform, err, {
      attempted: onComputer,
      portable: true,
      fastRefusals: 0,
    })
    expect(portable.failure).toMatchObject({ kind: "refusal", toCreate: true })
    expect(classify(err, onComputer).failure).toMatchObject({ kind: "error" })
  })
})

describe("a create refused before any prompt, where the platform-authenticator check said no", () => {
  const IPHONE_SAFARI =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1"
  const MAC_SAFARI =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15"
  afterEach(() => {
    vi.unstubAllGlobals()
  })
  const pageIn = async (userAgent: string, answer: boolean) => ({
    ...(await pageWithPlatformAuthenticator(userAgent, answer)),
    now: Date.now,
  })
  const fresh = (page: typeof platform, err: unknown, attempted: CreateAttempt) =>
    classifyCreateFailure(page, err, { attempted, portable: true, fastRefusals: 0 })
  const onPhone: CreateAttempt = { reach: "unknown" }

  it("shows an iPhone the card that says how to get a passkey, where it was silent", async () => {
    const page = await pageIn(IPHONE_SAFARI, false)
    expect(fresh(page, refusedAtOnce(), onPhone).failure).toMatchObject({
      kind: "refusal",
      toCreate: true,
      refusal: { name: "NoPlatformAuthenticator" },
    })
  })

  it("leaves an iPhone on its button when its prompt opened, or when its check said yes", async () => {
    expect(fresh(await pageIn(IPHONE_SAFARI, false), closed(), onPhone).failure).toEqual({
      kind: "silent",
    })
    expect(fresh(await pageIn(IPHONE_SAFARI, true), refusedAtOnce(), onPhone).failure).toEqual({
      kind: "silent",
    })
  })

  it("re-opens a laptop's sheet on the blocked line, as before", async () => {
    const { failure } = fresh(await pageIn(MAC_SAFARI, false), refusedAtOnce(), onComputer)
    expect(failure).toMatchObject({ kind: "reopen", openOn: "computer", reopened: "blocked" })
  })
})

describe("the picker a refusal opens again", () => {
  const deviceBound = {
    name: "passkey.deviceBound",
    message: "this computer's manager can't back the passkey up",
    choice: "computer",
    route: "this-device",
    reach: "unknown",
  } as CreateRefusal
  it.each([
    ["1Password, where its extension can answer", { extensionAdvice: "use" }, "1password"],
    ["the phone, where one can take over this computer's refusal", {}, "phone"],
    [
      "the sheet's own pick, where this computer reaches no phone",
      { reach: "no-hybrid" },
      undefined,
    ],
    [
      "the sheet's own pick, after the phone's route",
      { choice: "phone", route: "phone" },
      undefined,
    ],
  ] as const)("is %s", (_, over, choice) => {
    expect(reopenChoiceFor({ ...deviceBound, ...over })).toBe(choice)
  })
})
