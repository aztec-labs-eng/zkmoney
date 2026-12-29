import { useState, type ReactNode } from "react"
import {
  Checkbox,
  IconCircle,
  LogoTile,
  PrimaryGradientButton,
  SettingsRow,
} from "@obsidion/web-ds"
import type { PayDetails, PayMethodField, PayMethodProblems } from "@obsidion/front-core"
import {
  savePayDetails,
  setPayWayShown,
} from "@obsidion/wallet-features/flows/payDetails/payDetails"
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
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { BrandTile } from "../../parts/brand/BrandTile/BrandTile"
import { useCountryName } from "../../parts/hooks"
import { PayWayForm } from "../PayWayForm/PayWayForm"
import { AddWayModal } from "../AddWayModal/AddWayModal"
import { PayWayConfirmModal } from "../PayWayConfirmModal/PayWayConfirmModal"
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

/** Which saved ways a link shows, and how a check changes that. */
export interface ShownWays {
  ids: readonly number[]
  set: (id: number, on: boolean) => void
}

/**
 * How someone can pay: zk.money and any crypto wallet always, then the account's other ways, each
 * with its edit and a check for whether a link shows it, and a bank account or an app's handle to
 * add. Every check on a form runs on the device; Save publishes the account's next details. A form
 * open in it takes the page's title, and the page's back returns to the list.
 *
 * Unset, `shown` is the receive link's ways, kept on this device. `title` and `footer` let a flow
 * such as Split a bill host the same list.
 */
export function PayWaysEditor({
  page,
  onBack,
  title = copy.title,
  shown,
  footer,
}: {
  page: PayWaysPage
  onBack: () => void
  title?: string
  shown?: ShownWays
  footer?: ReactNode
}) {
  const session = useSession()
  const countryName = useCountryName()
  const { details, hidden } = usePayWays(session)
  const [editing, setEditingState] = useState<Editing | null>(null)
  const [problems, setProblems] = useState<PayMethodProblems>({})
  const [failure, setFailure] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [shake, setShake] = useState<PayMethodField>()
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [updating, setUpdating] = useState(false)
  const methods = details?.methods ?? []

  const setEditing = (next: Editing | null) => {
    setEditingState(next)
    setProblems({})
    setFailure(undefined)
    setRemoving(false)
    setUpdating(false)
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
      else if (editing.id !== undefined) setUpdating(true)
      else void save((newest) => withPayWay(newest, editing.draft, editing.id))
    }
    const saved = methods.find((m) => m.id === editing.id)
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
          saved={!!saved}
        />
        {failure && !removing && !updating && <span className="ww-receive__error">{failure}</span>}
        {saved ? (
          <div className={styles.actions}>
            <PrimaryGradientButton
              title={copy.remove}
              buttonStyle="secondary"
              isDisabled={busy}
              onClick={() => {
                setFailure(undefined)
                setRemoving(true)
              }}
            />
            <PrimaryGradientButton
              title={copy.saveChanges}
              isLoading={busy}
              isDimmed={!!missing}
              onClick={submit}
            />
          </div>
        ) : (
          <PrimaryGradientButton
            title={copy.add}
            isLoading={busy}
            isDimmed={!!missing}
            onClick={submit}
          />
        )}
        {removing && saved && (
          <PayWayConfirmModal
            title={copy.removeTitle}
            body={copy.removeBody}
            secondary={copy.cancel}
            primary={copy.remove}
            danger
            busy={busy}
            failure={failure}
            onSecondary={() => setRemoving(false)}
            onPrimary={() =>
              void save((newest) => ({ details: withoutPayWay(newest ?? details!, saved.id) }))
            }
            onClose={() => setRemoving(false)}
          />
        )}
        {updating && saved && (
          <PayWayConfirmModal
            title={copy.updateTitle}
            body={copy.updateBody}
            secondary={copy.cancel}
            primary={copy.confirmUpdate}
            busy={busy}
            failure={failure}
            onSecondary={() => setUpdating(false)}
            onPrimary={() => void save((newest) => withPayWay(newest, editing.draft, saved.id))}
            onClose={() => setUpdating(false)}
          />
        )}
      </div>,
    )
  }

  const isShown = (id: number) => (shown ? shown.ids.includes(id) : !hidden.includes(id))
  const setShown = (id: number, on: boolean) =>
    shown ? shown.set(id, on) : void setPayWayShown(session, id, on)
  return page(
    title,
    onBack,
    <div className={styles.editor}>
      <section className={styles.section}>
        <span className="ww-contacts__label">{copy.alwaysOn}</span>
        <div className="ww-contacts__group ww-lined-list">
          <SettingsRow
            leading={
              <span className={styles.brand}>
                <BrandTile />
              </span>
            }
            label={copy.zkMoney}
            labelSize={15}
            description={copy.private}
          />
          <SettingsRow
            leading={<IconCircle name="wallet" size={32} glyphSize={16} square />}
            label={copy.anyWallet}
            labelSize={15}
            description={copy.anyWalletNote}
          />
        </div>
      </section>
      <section className={styles.section}>
        <span className="ww-contacts__label">{copy.otherWays}</span>
        <div className="ww-contacts__group ww-lined-list">
          {methods.map((method) => {
            const draft = draftOf(method)
            const name = payWayTitle(method, countryName)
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
                label={name}
                labelSize={15}
                description={<span className={styles.detailText}>{payWayDetail(method)}</span>}
                trailing={
                  <span className={styles.trailing}>
                    {draft && (
                      <button
                        type="button"
                        className={`zkm-btn-reset zkm-pressable ${styles.edit}`}
                        aria-label={fmt(copy.editWay, { name })}
                        onClick={() => open(draft, method.id)}
                      >
                        {copy.edit}
                      </button>
                    )}
                    <Checkbox
                      label={fmt(copy.showWay, { name })}
                      checked={isShown(method.id)}
                      onChange={(on) => setShown(method.id, on)}
                    />
                  </span>
                }
              />
            )
          })}
          <SettingsRow
            leading={<IconCircle name="plus" size={32} glyphSize={16} square />}
            label={copy.addWay}
            labelSize={15}
            className="zkm-hover"
            onClick={() => setAdding(true)}
          />
        </div>
        <span className="ww-receive__hint">{copy.note}</span>
      </section>
      {footer}
      {adding && (
        <AddWayModal
          onBank={() => {
            setAdding(false)
            open(bankDraft(defaultBankCountry(navigator.languages) ?? ""))
          }}
          onOther={() => {
            setAdding(false)
            open({ kind: "app", app: DEFAULT_PAY_APP, handle: "" })
          }}
          onClose={() => setAdding(false)}
        />
      )}
    </div>,
  )
}
