import { useState, type ReactNode } from "react"
import {
  EmptyState,
  IconCircle,
  LogoTile,
  StepButton,
  PrimaryGradientButton,
  SettingsRow,
  TextLink,
} from "@obsidion/web-ds"
import type { PayDetails, PayMethodField, PayMethodProblems } from "@obsidion/front-core"
import { savePayDetails } from "@obsidion/wallet-features/flows/payDetails/payDetails"
import { usePayWays } from "@obsidion/wallet-features/flows/payDetails/usePayWays"
import {
  DEFAULT_PAY_APP,
  bankDraft,
  defaultBankCountry,
  draftOf,
  missingField,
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
import { payWayLogo } from "../../parts/payAppLogos"
import styles from "./PayWaysEditor.module.css"

interface Editing {
  /** The saved method being changed; none for a new one. */
  id?: number
  draft: PayWayDraft
  /** The draft as the form opened with it, so a Save with nothing changed only goes back. */
  opened: PayWayDraft
}

/** The page the editor sits in: its title, where its back goes, and what it shows. */
export type PayWaysPage = (title: string, back: () => void, body: ReactNode) => ReactNode

/**
 * The account's other ways to pay: each saved one, which opens its form, and a bank account or an
 * app's handle to add. Every check runs on the device; Save publishes the account's next details.
 * A form open in it takes the page's title, and the page's back returns to the list.
 */
export function PayWaysEditor({ page, onBack }: { page: PayWaysPage; onBack: () => void }) {
  const session = useSession()
  const countryName = useCountryName()
  const { details } = usePayWays(session)
  const [editing, setEditingState] = useState<Editing | null>(null)
  const [problems, setProblems] = useState<PayMethodProblems>({})
  const [failure, setFailure] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [shake, setShake] = useState<PayMethodField>()
  const methods = details?.methods ?? []

  const setEditing = (next: Editing | null) => {
    setEditingState(next)
    setProblems({})
    setFailure(undefined)
  }
  const open = (draft: PayWayDraft, id?: number) =>
    setEditing({ ...(id !== undefined && { id }), draft, opened: draft })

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
    const close = () => setEditing(null)
    const missing = missingField(editing.draft)
    const submit = () => {
      if (missing) return setShake(missing)
      if (JSON.stringify(editing.draft) === JSON.stringify(editing.opened)) return close()
      const result = withPayWay(details, editing.draft, editing.id)
      if ("full" in result) setFailure(copy.full)
      else if ("problems" in result) setProblems(result.problems)
      else void save((newest) => withPayWay(newest, editing.draft, editing.id))
    }
    const saved = methods.find((m) => m.id === editing.id)
    const removable = editing.id !== undefined && !!details
    const title = saved
      ? payWayTitle(saved, countryName)
      : editing.draft.kind === "bank"
      ? copy.addBank
      : copy.addAppTitle
    return page(
      title,
      close,
      <div className={styles.editor}>
        <PayWayForm
          draft={editing.draft}
          problems={problems}
          onChange={(draft) => setEditingState({ ...editing, draft })}
          shake={shake}
          onShaken={() => setShake(undefined)}
        />
        {failure && <span className="ww-receive__error">{failure}</span>}
        <div className={styles.actions}>
          {removable ? (
            <PrimaryGradientButton
              title={copy.remove}
              buttonStyle="danger"
              isDisabled={busy}
              onClick={() =>
                void save((newest) => ({ details: withoutPayWay(newest ?? details!, editing.id!) }))
              }
            />
          ) : (
            <PrimaryGradientButton
              title={copy.cancel}
              buttonStyle="secondary"
              isDisabled={busy}
              onClick={close}
            />
          )}
          <PrimaryGradientButton
            title={copy.save}
            isLoading={busy}
            isDimmed={!!missing}
            onClick={submit}
          />
        </div>
        {removable && (
          <TextLink className={styles.cancel} disabled={busy} onClick={close}>
            {copy.cancel}
          </TextLink>
        )}
      </div>,
    )
  }

  return page(
    copy.title,
    onBack,
    <div className={styles.editor}>
      {methods.length > 0 ? (
        <div className="ww-contacts__group ww-lined-list">
          {methods.map((method) => {
            const draft = draftOf(method)
            return (
              <SettingsRow
                key={method.id}
                leading={
                  method.kind === "bank" ? (
                    <IconCircle name="bank" size={32} glyphSize={16} square />
                  ) : (
                    <LogoTile name={payWayName(method)} src={payWayLogo(method)} />
                  )
                }
                label={payWayTitle(method, countryName)}
                description={payWayDetail(method)}
                disabled={!draft}
                trailing={
                  draft && <span className={`zkm-gradient-link ${styles.edit}`}>{copy.edit}</span>
                }
                onClick={draft ? () => open(draft, method.id) : undefined}
              />
            )
          })}
        </div>
      ) : (
        <EmptyState body={copy.empty} />
      )}
      <div className="ww-contacts__group ww-lined-list">
        <SettingsRow
          leading={<StepButton icon="plus" size="sm" />}
          label={copy.addBank}
          onClick={() => open(bankDraft(defaultBankCountry(navigator.languages) ?? ""))}
        />
        <SettingsRow
          leading={<StepButton icon="plus" size="sm" />}
          label={copy.addApp}
          onClick={() => open({ kind: "app", app: DEFAULT_PAY_APP, handle: "" })}
        />
      </div>
      <span className="ww-contacts__label">{copy.note}</span>
    </div>,
  )
}
