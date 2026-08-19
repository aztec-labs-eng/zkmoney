import { useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { useContactsDirectory, type ContactRow } from "@obsidion/front-core"
import {
  GradientInitialAvatar,
  GradientText,
  Icon,
  RowChevron,
  Spinner,
  avatarColors,
} from "@obsidion/web-ds"
import { useInlineContactSearch } from "../contacts/useInlineContactSearch"
import { headerSearchState, type HeaderSearchState } from "./searchView"

/**
 * Header tag lookup (ULT-682): inline dropdown attached to the top-bar search field. Saved
 * contacts match loosely; a non-contact needs the full exact @tag (the shared inline registry
 * resolution). Selecting a row opens the contact conversation view — a non-contact tag is saved
 * through the fresh-manifest confirm first, same as every other add path.
 */
export function HeaderSearch() {
  const navigate = useNavigate()
  const { contacts, refresh } = useContactsDirectory()
  const [query, setQuery] = useState("")
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const inline = useInlineContactSearch(contacts, query, refresh)

  const state: HeaderSearchState = open
    ? headerSearchState(contacts, query, inline.panel)
    : { kind: "closed" }

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener("mousedown", onDown)
    return () => document.removeEventListener("mousedown", onDown)
  }, [open])

  const openConversation = (idOrTag: string) => {
    setQuery("")
    setOpen(false)
    navigate(`/contacts/${encodeURIComponent(idOrTag)}`)
  }

  const openNonContact = async (tag: string) => {
    const added = await inline.save(tag)
    if (added) openConversation(added.tag)
  }

  return (
    <div className="ww-search" ref={rootRef} role="search" data-testid="topbar-search">
      <div className="ww-search__field">
        <Icon name="search" size={15} color="#BFC2D7" />
        <input
          value={query}
          data-testid="header-search-input"
          aria-label="Search tag"
          placeholder="Search tag"
          onChange={(e) => {
            setQuery(e.target.value)
            setOpen(true)
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpen(false)
          }}
        />
        <span className="ww-search__suffix zkm-type-caption">.zk.money</span>
      </div>

      {state.kind !== "closed" && (
        <div className="ww-search__dropdown" data-testid="search-dropdown">
          {state.kind === "loading" && (
            <div className="ww-search__status">
              <Spinner size={16} color="var(--accent-cyan)" />
              <span className="zkm-type-body-sm" style={{ color: "var(--text-primary)" }}>
                Looking up...
              </span>
            </div>
          )}

          {state.kind === "not-found" && (
            <div className="ww-search__status" data-testid="search-not-found">
              <span className="ww-search__status-icon">
                <Icon name="person" size={14} color="#BFC2D7" />
              </span>
              <span className="ww-search__status-text">
                <span className="zkm-type-body-sm" style={{ color: "var(--text-primary)" }}>
                  User not found
                </span>
                <span className="zkm-type-caption" style={{ color: "var(--text-secondary)" }}>
                  To find a user type full @tag
                </span>
              </span>
            </div>
          )}

          {state.kind === "results" && (
            <>
              {state.contacts.map((c: ContactRow) => (
                <button
                  key={c.id}
                  type="button"
                  className="zkm-btn-reset ww-search__row"
                  data-testid="search-contact-row"
                  onClick={() => openConversation(c.id)}
                >
                  <GradientInitialAvatar name={c.tag} colors={avatarColors(c.tag)} size={36} />
                  <span className="ww-search__row-text">
                    <GradientText size={14} weight={600}>
                      @{c.tag}
                    </GradientText>
                    <span className="zkm-type-caption" style={{ color: "var(--text-secondary)" }}>
                      .zk.money
                    </span>
                  </span>
                  <span className="zkm-row-spacer" />
                  <RowChevron />
                </button>
              ))}
              {state.nonContactTag && (
                <button
                  type="button"
                  className="zkm-btn-reset ww-search__row"
                  data-testid="search-non-contact-row"
                  disabled={inline.isSaving}
                  onClick={() => void openNonContact(state.nonContactTag!)}
                >
                  <GradientInitialAvatar
                    name={state.nonContactTag}
                    colors={avatarColors(state.nonContactTag)}
                    size={36}
                  />
                  <span className="ww-search__row-text">
                    <GradientText size={14} weight={600}>
                      @{state.nonContactTag}
                    </GradientText>
                    <span className="zkm-type-caption" style={{ color: "var(--text-secondary)" }}>
                      .zk.money
                    </span>
                  </span>
                  <span className="zkm-row-spacer" />
                  <span className="zkm-type-caption" style={{ color: "var(--text-secondary)" }}>
                    Not a contact
                  </span>
                  <RowChevron />
                </button>
              )}
            </>
          )}

          {inline.saveError && (
            <span
              className="zkm-type-caption"
              style={{ color: "var(--accent-pink)", padding: "4px 12px 8px" }}
            >
              {inline.saveError}
            </span>
          )}
        </div>
      )}
    </div>
  )
}
