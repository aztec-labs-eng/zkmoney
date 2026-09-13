import type { AwsRum } from "aws-rum-web"
import {
  safeWalletRumError,
  shouldIgnoreWalletRumError,
  walletRumHttpAllowlist,
  walletRumPage,
} from "./rumPolicy"

interface RumEnvironment {
  appMonitorId: string
  identityPoolId: string
  region: string
  releaseId: string
  sessionSampleRate: number
}

let consentResolved = false
let desiredEnabled = false
let clientPromise: Promise<AwsRum | undefined> | undefined
let currentPage: string | undefined
let recordedPage: string | undefined
let pendingPreConsentError: Error | undefined

function validEnvironment(candidate: Record<string, unknown>): RumEnvironment | undefined {
  if (
    typeof candidate.appMonitorId !== "string" ||
    candidate.appMonitorId.trim() === "" ||
    typeof candidate.identityPoolId !== "string" ||
    candidate.identityPoolId.trim() === "" ||
    typeof candidate.region !== "string" ||
    candidate.region.trim() === "" ||
    typeof candidate.releaseId !== "string" ||
    candidate.releaseId.trim() === "" ||
    typeof candidate.sessionSampleRate !== "number" ||
    !Number.isFinite(candidate.sessionSampleRate) ||
    candidate.sessionSampleRate < 0 ||
    candidate.sessionSampleRate > 1
  )
    return undefined
  return candidate as unknown as RumEnvironment
}

function bakedRumEnvironment(): RumEnvironment | undefined {
  const sessionSampleRate = Number(import.meta.env.VITE_RUM_SESSION_SAMPLE_RATE ?? "1")
  return validEnvironment({
    appMonitorId: import.meta.env.VITE_RUM_APP_MONITOR_ID?.trim(),
    identityPoolId: import.meta.env.VITE_RUM_IDENTITY_POOL_ID?.trim(),
    region: import.meta.env.VITE_RUM_REGION?.trim(),
    releaseId: import.meta.env.VITE_APP_VERSION?.trim(),
    sessionSampleRate,
  })
}

function parseRuntimeEnvironment(value: unknown): RumEnvironment | undefined {
  if (!value || typeof value !== "object") return undefined
  const candidate = value as Record<string, unknown>
  if (candidate.enabled !== true) return undefined
  return validEnvironment(candidate)
}

async function rumEnvironment(): Promise<RumEnvironment | undefined> {
  try {
    const response = await fetch("/rum-config.json", { cache: "no-store", credentials: "omit" })
    if (response.ok && response.headers.get("content-type")?.includes("application/json"))
      return parseRuntimeEnvironment(await response.json())
  } catch {
    // A missing runtime document is normal in local development and before the first RUM apply.
  }
  return bakedRumEnvironment()
}

async function getClient(): Promise<AwsRum | undefined> {
  return (clientPromise ??= rumEnvironment()
    .then(async (env) => {
      if (!env) return undefined
      const { AwsRum } = await import("aws-rum-web")
      return new AwsRum(env.appMonitorId, env.releaseId, env.region, {
        allowCookies: false,
        disableAutoPageView: true,
        enableXRay: false,
        identityPoolId: env.identityPoolId,
        recordResourceUrl: false,
        releaseId: env.releaseId,
        sessionSampleRate: env.sessionSampleRate,
        telemetries: [
          ["errors", { stackTraceLength: 200, ignore: shouldIgnoreWalletRumError }],
          [
            "http",
            {
              addXRayTraceIdHeader: false,
              recordAllRequests: false,
              stackTraceLength: 0,
              urlsToExclude: [],
              urlsToInclude: walletRumHttpAllowlist(),
            },
          ],
          "performance",
        ],
      })
    })
    .catch(() => undefined))
}

export function setWalletRumEnabled(enabled: boolean): void {
  consentResolved = true
  desiredEnabled = enabled
  if (!enabled) {
    pendingPreConsentError = undefined
    recordedPage = undefined
    void clientPromise?.then((client) => client?.disable())
    return
  }
  void getClient().then((client) => {
    if (!client) return
    if (!desiredEnabled) return client.disable()
    client.enable()
    recordWalletRumPage(window.location.pathname)
    if (pendingPreConsentError) {
      client.recordError(pendingPreConsentError)
      pendingPreConsentError = undefined
    }
  })
}

export function bindWalletRumConsent(
  getConsent: () => boolean,
  subscribe: (listener: () => void) => () => void,
): () => void {
  const update = () => setWalletRumEnabled(getConsent())
  update()
  return subscribe(update)
}

export function recordWalletRumPage(pathname: string): void {
  const page = walletRumPage(pathname)
  currentPage = page
  if (!desiredEnabled) return
  void clientPromise?.then((client) => {
    if (!client || !desiredEnabled || currentPage !== page || recordedPage === page) return
    client.recordPageView(page)
    recordedPage = page
  })
}

export function recordWalletRumError(error: unknown): void {
  if (!safeWalletRumError(error)) return
  if (!consentResolved) {
    pendingPreConsentError = error
    return
  }
  if (!desiredEnabled) return
  void clientPromise?.then((client) => client?.recordError(error))
}
