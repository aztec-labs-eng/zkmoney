import type { AdmissionPoll } from "../lib/rewards/constants"
import { sitePath } from "../lib/sitePath"

const MIN_REFRESH_MS = 5 * 60_000
const REFRESH_JITTER_MS = 5 * 60_000

export const ADMISSION_QUERY_KEY = ["admission"] as const

export const nextAdmissionRefreshMs = (random = Math.random) =>
  MIN_REFRESH_MS + Math.floor(random() * REFRESH_JITTER_MS)

export async function fetchAdmission(signal?: AbortSignal): Promise<AdmissionPoll | null> {
  try {
    const res = await fetch(sitePath("/api/admission"), {
      cache: "no-store",
      headers: { accept: "application/json" },
      signal,
    })
    if (!res.ok) return null
    const { status, queuePosition, friendsReserved } = ((await res.json()) ?? {}) as {
      status?: unknown
      queuePosition?: unknown
      friendsReserved?: unknown
    }
    const friends = typeof friendsReserved === "number" ? friendsReserved : 0
    if (status === "granted") return { status, queuePosition: null, friendsReserved: friends }
    if (status === "queued" && typeof queuePosition === "number") {
      return { status, queuePosition, friendsReserved: friends }
    }
    return null
  } catch {
    return null
  }
}
