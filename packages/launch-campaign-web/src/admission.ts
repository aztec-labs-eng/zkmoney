import type { AdmissionState } from "../lib/rewards/constants"

const MIN_REFRESH_MS = 5 * 60_000
const REFRESH_JITTER_MS = 5 * 60_000

export const ADMISSION_QUERY_KEY = ["admission"] as const

export const nextAdmissionRefreshMs = (random = Math.random) =>
  MIN_REFRESH_MS + Math.floor(random() * REFRESH_JITTER_MS)

export async function fetchAdmission(signal?: AbortSignal): Promise<AdmissionState | null> {
  try {
    const res = await fetch("/api/admission", {
      cache: "no-store",
      headers: { accept: "application/json" },
      signal,
    })
    if (!res.ok) return null
    const { status, queuePosition } = ((await res.json()) ?? {}) as {
      status?: unknown
      queuePosition?: unknown
    }
    if (status === "granted") return { status, queuePosition: null }
    if (status === "queued" && typeof queuePosition === "number") return { status, queuePosition }
    return null
  } catch {
    return null
  }
}
