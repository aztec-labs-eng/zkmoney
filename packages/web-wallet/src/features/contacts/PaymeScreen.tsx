import { useEffect, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { ContactStorage } from "@obsidion/front-core"
import { PrimaryGradientButton, Spinner } from "@obsidion/web-ds"
import { findContactEntry } from "./contactsView"
import { addContact } from "./useInlineContactSearch"
import { resolveTagForCommit } from "./registryResolution"

/**
 * /payme/<tag> — the pay destination the Share @tag QR encodes. Resolves the tag against the
 * Registry (saving it as a contact when new) and lands on the send flow for that user.
 */
export function PaymeScreen() {
  const navigate = useNavigate()
  const { tag: rawTag } = useParams()
  const tag = (rawTag ?? "").toLowerCase()
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!tag) {
      setError("This link is missing a tag.")
      return
    }
    let cancelled = false
    const resolve = async () => {
      const entries = await ContactStorage.get().getEntries()
      if (!findContactEntry(entries, tag)) {
        const resolved = await resolveTagForCommit(tag)
        if (resolved.status !== "resolved") {
          if (!cancelled) setError(`No user found for @${tag}.zk.money`)
          return
        }
        await addContact(`@${tag}`, resolved.l2Address, undefined, true, tag)
      }
      if (!cancelled) navigate(`/contacts/${encodeURIComponent(tag)}/send`, { replace: true })
    }
    resolve().catch(() => {
      if (!cancelled) setError(`Couldn't look up @${tag}.zk.money — try again in a moment.`)
    })
    return () => {
      cancelled = true
    }
  }, [tag, navigate])

  return (
    <div className="ww-flow" data-testid="payme-screen">
      {error ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 16, padding: "24px 0" }}>
          <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
            {error}
          </span>
          <PrimaryGradientButton title="Back to Home" onClick={() => navigate("/")} />
        </div>
      ) : (
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "24px 0" }}>
          <Spinner />
          <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
            Finding @{tag}…
          </span>
        </div>
      )}
    </div>
  )
}
