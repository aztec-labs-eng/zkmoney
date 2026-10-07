import { useState } from "react"
import { clearProfileDraft, hasProfileDraft } from "./configDraft"

export function PreviewDraftRecovery() {
  const [error, setError] = useState<string>()
  if (!hasProfileDraft()) return null

  const clear = () => {
    try {
      clearProfileDraft()
      location.reload()
    } catch (cause) {
      setError((cause as Error).message)
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={clear}
        style={{ minHeight: 44, padding: "0 20px", fontSize: 16 }}
      >
        Use live config profile
      </button>
      {error && <p role="alert">{error}</p>}
    </>
  )
}
