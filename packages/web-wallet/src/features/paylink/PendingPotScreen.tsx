import { useEffect, useMemo, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { RequestStorage, type PaymentRequest } from "@obsidion/front-core"
import { DoubleCheckIcon, Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { getConfig } from "../../config/env"
import { acceptRequestById, declineRequestById } from "../contacts/requestActions"
import { PotsScreen } from "../../ui/screens/PotsScreen"
import { PayModalChrome } from "../../ui/PayModalChrome"
import { useBack } from "../../ui/hooks"
import { splitModeInviteLine } from "./potDraft"
import { pendingPotRows, pendingPotTitle, type PendingPotRow } from "./pendingPots"

/**
 * `/pots/invite#<requestId>`: an invitation this wallet has not answered. Everything shown comes
 * off the invite that arrived in chat, so Join is the same tx-free accept signal the chat bubble
 * sends. A pot's row disappears from Groups & Links the moment the creator's link arrives; a
 * group's the moment it is joined, because a group needs nothing created.
 */
// Report contexts stay literal here: zkmoney-api exports only a static vocabulary.
const REPORT_CONTEXT = { join: "paylink:pot-join", decline: "paylink:pot-decline" } as const

export function PendingPotScreen() {
  const navigate = useNavigate()
  const back = useBack("/pots")
  const requestId = useLocation().hash.replace(/^#/, "")
  const [rows, setRows] = useState<PaymentRequest[]>([])
  const [busy, setBusy] = useState<"join" | "decline">()

  useEffect(() => {
    const read = () =>
      void RequestStorage.get()
        .list()
        .then(setRows)
        .catch(() => setRows([]))
    read()
    return RequestStorage.get().subscribe(read)
  }, [])

  const pending = useMemo<PendingPotRow | undefined>(
    () => pendingPotRows(rows).find((r) => r.requestId === requestId),
    [rows, requestId],
  )

  const run = async (kind: keyof typeof REPORT_CONTEXT, fn: () => Promise<unknown>) => {
    setBusy(kind)
    try {
      await fn()
    } catch (e) {
      showReportableError(e, REPORT_CONTEXT[kind])
    } finally {
      setBusy(undefined)
    }
  }

  const avatar = (
    <span className="ww-send-option__icon">
      <Icon name="person" size={24} color="#fff" />
    </span>
  )

  return (
    <>
      <PotsScreen />
      <div className="ww-modal-overlay">
        <div className="ww-modal ww-pay" onClick={(e) => e.stopPropagation()}>
          {!getConfig().splitLinksEnabled || !pending ? (
            <>
              <PayModalChrome title="Invite" subtitle="" onClose={back} avatar={avatar} />
              <span className="ww-pot-hint">
                {getConfig().splitLinksEnabled
                  ? "This invite is no longer open."
                  : "Pots and groups aren't enabled in this build."}
              </span>
              <div className="ww-pay__form">
                <PrimaryGradientButton
                  title="Done"
                  buttonStyle="dark"
                  onClick={() => navigate("/pots", { replace: true })}
                />
              </div>
            </>
          ) : (
            <>
              <PayModalChrome
                title={pendingPotTitle(pending)}
                subtitle={`@${pending.creatorTag} invited you`}
                onClose={back}
                avatar={pending.state === "joined" ? <DoubleCheckIcon size={40} /> : avatar}
              />
              <div className="ww-pay__form">
                <div className="ww-pay__summary">
                  <div className="ww-pot-row">
                    <span className="ww-pot-row__who">Type</span>
                    <span className="ww-pot-row__status">
                      {pending.kind === "group" ? "Group" : "Pot"}
                    </span>
                  </div>
                  {pending.kind === "pot" && (
                    <div className="ww-pot-row">
                      <span className="ww-pot-row__who">Payout</span>
                      <span className="ww-pot-row__status">
                        {splitModeInviteLine(pending.mode, `@${pending.creatorTag}`)}
                      </span>
                    </div>
                  )}
                  <div className="ww-pot-row">
                    <span className="ww-pot-row__who">You</span>
                    <span className="ww-pot-row__status">
                      <span data-tone={pending.state === "joined" ? "green" : undefined}>
                        {pending.state === "joined" ? "Joined" : "Invited"}
                      </span>
                    </span>
                  </div>
                </div>
                <span className="ww-pot-hint">
                  {pending.kind === "group"
                    ? "Everyone records what they paid for. No money moves until you settle up."
                    : `It starts once @${pending.creatorTag} creates it. Nothing moves until then.`}
                </span>
                {pending.state === "invited" ? (
                  <>
                    <PrimaryGradientButton
                      title={busy === "join" ? "Joining…" : "Join"}
                      isDisabled={!!busy}
                      onClick={() => void run("join", () => acceptRequestById(pending.requestId))}
                    />
                    <PrimaryGradientButton
                      title={busy === "decline" ? "Declining…" : "Decline"}
                      buttonStyle="dark"
                      isDisabled={!!busy}
                      onClick={() =>
                        void run("decline", async () => {
                          await declineRequestById(pending.requestId)
                          navigate("/pots", { replace: true })
                        })
                      }
                    />
                  </>
                ) : (
                  <PrimaryGradientButton
                    title="Done"
                    buttonStyle="dark"
                    onClick={() => navigate("/pots", { replace: true })}
                  />
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </>
  )
}
