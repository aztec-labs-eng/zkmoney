import { useState } from "react"
import { errorMessage } from "../errors/catalog"
import { reloadPage } from "../platform/storage/pageExit"
import { clearConfigDraft, hasConfigDraft } from "./configDraft"
import copy from "./PreviewDraftRecovery.copy"

export function PreviewDraftRecovery() {
  const [error, setError] = useState<string>()
  if (!hasConfigDraft("profile") && !error) return null

  const clear = async () => {
    try {
      clearConfigDraft("profile")
      await reloadPage()
    } catch (cause) {
      console.warn("[config-draft]", cause)
      setError(errorMessage(cause))
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void clear()}
        style={{ minHeight: 44, padding: "0 20px", fontSize: 16 }}
      >
        {copy.useLive}
      </button>
      {error && <p role="alert">{error}</p>}
    </>
  )
}
