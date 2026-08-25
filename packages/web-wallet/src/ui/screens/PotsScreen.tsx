import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import {
  GlassCircleButton,
  GradientText,
  Icon,
  IconCircle,
  PrimaryGradientButton,
} from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import {
  forgetLink,
  listLinkRecords,
  type LinkRecord,
  type LinkRecordFlavor,
} from "../../features/paylink/linkRecords"
import { isSharedLink, linkRowDetail, useLinkTotals } from "../../features/paylink/linkTotals"
import { loadPotDraft, potKindOfDraft } from "../../features/paylink/potDraft"

const FLAVOR_LABELS: Record<LinkRecordFlavor, string> = {
  direct: "Payment link",
  email: "Email link",
  split: "Pot",
  group: "Group",
}

const FLAVOR_ICONS: Record<LinkRecordFlavor, string> = {
  direct: "link",
  email: "mail",
  split: "person",
  group: "person",
}

/** Pots and groups reopen inside the shell; payment links reopen on the shared /link surface. */
function recordPath(r: LinkRecord): string {
  if (r.flavor === "split") return `/pots/pot#${r.fragment}`
  if (r.flavor === "group") return `/pots/group#${r.fragment}`
  return `/link#${r.fragment}`
}

/** Pots & Groups: every shared balance and payment link this browser created or opened, newest
 *  first, tap to reopen. Pots and groups additionally carry their live balance, read in the
 *  background. */
export function PotsScreen() {
  const navigate = useNavigate()
  const [records, setRecords] = useState<LinkRecord[]>(() => listLinkRecords(localStorage))
  const draft = loadPotDraft(localStorage)
  const draftKind = potKindOfDraft(draft)
  const totals = useLinkTotals(records)
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const shared = records.filter(isSharedLink)
  const plain = records.filter((r) => !isSharedLink(r))

  const remove = (fragment: string) => {
    forgetLink(localStorage, fragment)
    setRecords(listLinkRecords(localStorage))
  }

  const row = (r: LinkRecord) => (
    <div key={r.fragment} className="ww-links__row">
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-links__main"
        onClick={() => navigate(recordPath(r))}
      >
        <IconCircle name={FLAVOR_ICONS[r.flavor]} />
        <span className="ww-links__text">
          <span className="ww-links__title">
            {FLAVOR_LABELS[r.flavor]} · {linkRowDetail(r, totals.get(r.fragment), decimals)}
          </span>
          <span className="ww-links__sub">
            {r.role === "created" ? "Created" : "Opened"}{" "}
            {new Date(r.createdAt).toLocaleDateString()}
          </span>
        </span>
      </button>
      <GlassCircleButton size={32} ariaLabel="Remove from list" onClick={() => remove(r.fragment)}>
        <Icon name="x" size={12} color="var(--text-secondary)" />
      </GlassCircleButton>
    </div>
  )

  return (
    <div className="ww-panel">
      <div className="ww-panel__head">
        <GradientText size={24} weight={700}>
          Pots &amp; Groups
        </GradientText>
      </div>
      <div className="ww-panel__scroll">
        <div className="ww-links__actions">
          {getConfig().splitLinksEnabled && (
            <>
              <PrimaryGradientButton title="New pot" onClick={() => navigate("/pots/new-pot")} />
              <PrimaryGradientButton
                title="New group"
                onClick={() => navigate("/pots/new-group")}
              />
            </>
          )}
          <PrimaryGradientButton title="New link" onClick={() => navigate("/pots/new-link")} />
        </div>

        {records.length === 0 && !draft ? (
          <div className="ww-empty">
            <span>
              Pots, groups and payment links you create or open show up here. The link is the only
              key to its funds. This list is stored in this browser.
            </span>
          </div>
        ) : (
          <>
            {(shared.length > 0 || draft) && (
              <div className="ww-contacts__section">
                <span className="ww-contacts__label">Pots &amp; groups</span>
                <div className="ww-contacts__group">
                  {draft && (
                    <div className="ww-links__row">
                      <button
                        type="button"
                        className="zkm-btn-reset zkm-pressable ww-links__main"
                        onClick={() =>
                          navigate(draftKind === "group" ? "/pots/new-group" : "/pots/new-pot")
                        }
                      >
                        <IconCircle name="person" />
                        <span className="ww-links__text">
                          <span className="ww-links__title">
                            {draftKind === "group" ? "Group" : "Pot"} draft ·{" "}
                            {draft.members.length + 1} members
                          </span>
                          <span className="ww-links__sub">Waiting for members to join</span>
                        </span>
                      </button>
                    </div>
                  )}
                  {shared.map(row)}
                </div>
              </div>
            )}
            {plain.length > 0 && (
              <div className="ww-contacts__section">
                <span className="ww-contacts__label">Payment links</span>
                <div className="ww-contacts__group">{plain.map(row)}</div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
