import type { AdmissionState } from "../lib/rewards/constants"

export async function fetchAdmission(): Promise<AdmissionState | null> {
  try {
    const res = await fetch("/api/admission", { headers: { accept: "application/json" } })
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
