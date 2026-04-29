/**
 * Maps a thrown error from the `TagService.updateTag` pipeline to user-facing
 * copy. `TagService` collapses all non-2xx responses into
 * `throw new Error(body.error || "Update failed: <status>")`, so we classify
 * by the error message string. Matches the real backend response shapes at
 * `packages/platform/ens-gateway/src/routes/updateTag.ts`.
 *
 * Known error classes:
 * - 409 "tag already taken"
 * - 403 "edit limit reached"  (NOT 410 — backend returns 403 for editCount)
 * - 403 "tag does not belong to this account"
 * - 400 "App Attest assertion required for attested accounts"
 * - Network / unknown → generic
 */
export function classifyTagError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  const lower = raw.toLowerCase()

  if (lower.includes("already taken") || lower.includes("tag taken")) {
    return "That tag is taken"
  }
  if (lower.includes("edit limit")) {
    return "Tag can only be changed once"
  }
  if (lower.includes("does not belong")) {
    return "Couldn't verify your tag — please restart the app"
  }
  if (lower.includes("app attest") || lower.includes("attestation required")) {
    return "Attestation unavailable. Try on a real device if using the simulator."
  }
  if (lower.includes("network") || lower.includes("fetch") || lower.includes("timeout")) {
    return "Network issue — please check your connection and try again"
  }
  return "Couldn't update tag — try again"
}
