import type {
  PasskeyAnswerEvidence,
  PasskeyAssertRequest,
  PasskeyAssertResult,
  PasskeyCeremony,
  PasskeyCeremonyProps,
  PasskeyCreateRequest,
  PasskeyCreateResult,
  PasskeyRequestHook,
  PasskeyRequestScope,
  PasskeyRequestSignal,
  PasskeyTelemetry,
} from "@obsidion/passkey-web"
import { testAnalytics } from "./analytics"

type Kind = PasskeyRequestSignal["kind"]

export type HeldRequest = {
  kind: Kind
  answer: (evidence?: PasskeyAnswerEvidence) => void
  reject: (error: unknown) => void
  settled: Promise<unknown>
}

export const LOCAL_ANSWER: PasskeyAnswerEvidence = {
  authenticatorAttachment: "platform",
  backupEligible: true,
}

const CREATED: PasskeyCreateResult = {
  credentialId: "held",
  pubkey: new Uint8Array(64),
  transports: undefined,
  userHandle: new Uint8Array(0),
}
const ASSERTED: PasskeyAssertResult = {
  credentialId: "held",
  signatureDer: new Uint8Array(0),
  authenticatorData: new Uint8Array(37),
  clientDataJSON: new Uint8Array(0),
}

class HeldCeremony implements PasskeyCeremony {
  readonly requests: Omit<HeldRequest, "settled">[] = []

  constructor(private readonly hear: PasskeyRequestHook) {}

  create(request: PasskeyCreateRequest): Promise<PasskeyCreateResult> {
    return this.hold("create", request, CREATED)
  }

  assert(request: PasskeyAssertRequest): Promise<PasskeyAssertResult> {
    return this.hold("assert", request, ASSERTED)
  }

  private hold<T>(
    kind: Kind,
    request: PasskeyCreateRequest | PasskeyAssertRequest,
    result: T,
  ): Promise<T> {
    this.hear({ phase: "issued", kind, request } as PasskeyRequestSignal)
    return new Promise<T>((resolve, reject) => {
      this.requests.push({
        kind,
        answer: (evidence = LOCAL_ANSWER) => {
          this.hear({ phase: "answered", kind, request, evidence } as PasskeyRequestSignal)
          resolve(result)
        },
        reject,
      })
      const { signal } = request as PasskeyAssertRequest
      signal?.addEventListener("abort", () =>
        reject(new DOMException("The request was aborted.", "AbortError")),
      )
    })
  }
}

export async function passkeyTelemetryHarness(
  tracker?: Pick<PasskeyTelemetry, "requestHook" | "wrap">,
) {
  const passkeyTelemetry = tracker ?? testAnalytics().passkeys.tracker
  const held = new HeldCeremony((signal) => passkeyTelemetry.requestHook(signal))
  const ceremony = passkeyTelemetry.wrap(held)

  const request = (
    kind: Kind = "assert",
    signal?: AbortSignal,
    own?: PasskeyRequestScope,
  ): HeldRequest => {
    const asking = own ? own(ceremony) : ceremony
    const settled: Promise<unknown> =
      kind === "create"
        ? asking.create({
            rpId: "localhost",
            rpName: "zk.money",
            userName: "@test",
            prfFirstSalt: new Uint8Array(32),
          })
        : asking.assert({
            rpId: "localhost",
            challenge: new Uint8Array(32),
            ...(signal ? { signal } : {}),
          })
    settled.catch(() => {})
    return { ...held.requests.at(-1)!, settled }
  }

  return {
    request,
    answered: (kind: Kind = "assert", own?: PasskeyRequestScope) => {
      const held = request(kind, undefined, own)
      held.answer()
      return held.settled
    },
  }
}

export const passkeyEvents = (fireEvent: { mock: { calls: unknown[][] } }) =>
  fireEvent.mock.calls
    .filter(([name]) => name === "passkey_ceremony")
    .map(([, props]) => props as PasskeyCeremonyProps)

export const pageHide = () => window.dispatchEvent(new Event("pagehide"))
