import { useState } from "react"
import { GradientInitialAvatar, PrimaryGradientButton, SettingsRow } from "@obsidion/web-ds"
import type { PayDetails, PayMethodProblems } from "@obsidion/front-core"
import { savePayDetails } from "@obsidion/wallet-features/flows/payDetails/payDetails"
import { usePayWays } from "@obsidion/wallet-features/flows/payDetails/usePayWays"
import {
  bankDraft,
  defaultBankCountry,
  draftOf,
  payWayDetail,
  payWayName,
  payWayTitle,
  withPayWay,
  withoutPayWay,
  type PayWayDraft,
  type PayWaySave,
} from "@obsidion/wallet-features/flows/payDetails/payWays"
import { errorCopy } from "@obsidion/wallet-features/errorCatalog"
import copy from "@obsidion/wallet-features/payDetails/PayWaysEditor/PayWaysEditor.copy"
import { useSession } from "../../../session/session"
import { useCountryName } from "../../parts/hooks"
import { PayWayForm } from "../PayWayForm/PayWayForm"
import styles from "./PayWaysEditor.module.css"

interface Editing {
  /** The saved method being changed; none for a new one. */
  id?: number
  draft: PayWayDraft
}

/**
 * The account's other ways to pay: each saved one, which opens its form, and a bank account or an
 * app's handle to add. Every check runs on the device; Save publishes the account's next details.
 */
export function PayWaysEditor() {
  const session = useSession()
  const countryName = useCountryName()
  const { details } = usePayWays(session)
  const [editing, setEditingState] = useState<Editing | null>(null)
  const [problems, setProblems] = useState<PayMethodProblems>({})
  const [failure, setFailure] = useState<string>()
  const [busy, setBusy] = useState(false)
  const methods = details?.methods ?? []

  const setEditing = (next: Editing | null) => {
    setEditingState(next)
    setProblems({})
    setFailure(undefined)
  }

  const save = async (change: (newest: PayDetails | undefined) => PayWaySave) => {
    setBusy(true)
    setFailure(undefined)
    try {
      const result = await savePayDetails(session, change)
      if ("full" in result) setFailure(copy.full)
      else if ("problems" in result) setProblems(result.problems)
      else setEditing(null)
    } catch (cause) {
      setFailure(errorCopy(cause) ?? copy.notSaved)
    } finally {
      setBusy(false)
    }
  }

  if (editing) {
    const submit = () => {
      const result = withPayWay(details, editing.draft, editing.id)
      if ("full" in result) setFailure(copy.full)
      else if ("problems" in result) setProblems(result.problems)
      else void save((newest) => withPayWay(newest, editing.draft, editing.id))
    }
    return (
      <div className={styles.editor}>
        <PayWayForm
          draft={editing.draft}
          problems={problems}
          onChange={(draft) => setEditingState({ ...editing, draft })}
        />
        {failure && <span className="ww-receive__error">{failure}</span>}
        <PrimaryGradientButton title={copy.save} isLoading={busy} onClick={submit} />
        <div className="ww-receive__actions">
          <PrimaryGradientButton
            title={copy.cancel}
            buttonStyle="secondary"
            isDisabled={busy}
            onClick={() => setEditing(null)}
          />
          {editing.id !== undefined && details && (
            <PrimaryGradientButton
              title={copy.remove}
              buttonStyle="danger"
              isDisabled={busy}
              onClick={() =>
                void save((newest) => ({ details: withoutPayWay(newest ?? details, editing.id!) }))
              }
            />
          )}
        </div>
      </div>
    )
  }

  return (
    <div className={styles.editor}>
      {methods.length > 0 ? (
        <div className="ww-contacts__group">
          {methods.map((method) => {
            const draft = draftOf(method)
            return (
              <SettingsRow
                key={method.id}
                icon={method.kind === "bank" ? "bank" : undefined}
                leading={
                  method.kind === "bank" ? undefined : (
                    <GradientInitialAvatar name={payWayName(method)} size={40} />
                  )
                }
                label={payWayTitle(method, countryName)}
                description={payWayDetail(method)}
                disabled={!draft}
                trailing={
                  draft && <span className={`zkm-gradient-link ${styles.edit}`}>{copy.edit}</span>
                }
                onClick={draft ? () => setEditing({ id: method.id, draft }) : undefined}
              />
            )
          })}
        </div>
      ) : (
        <span className="ww-contacts__label">{copy.empty}</span>
      )}
      <div className="ww-contacts__group">
        <SettingsRow
          icon="plus"
          label={copy.addBank}
          onClick={() =>
            setEditing({ draft: bankDraft(defaultBankCountry(navigator.languages) ?? "") })
          }
        />
        <SettingsRow
          icon="plus"
          label={copy.addApp}
          onClick={() => setEditing({ draft: { kind: "app", app: "paypal", handle: "" } })}
        />
      </div>
      <span className="ww-contacts__label">{copy.note}</span>
    </div>
  )
}
