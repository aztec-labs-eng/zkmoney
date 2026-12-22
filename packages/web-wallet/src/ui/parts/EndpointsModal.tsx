import { useState } from "react"
import { GradientText, PrimaryGradientButton } from "@obsidion/web-ds"
import type { WebWalletConfig } from "../../config/env"
import {
  useLeavingLosesTransaction,
  type OpenSession,
} from "@obsidion/wallet-features/flows/operations/useOperations"
import type { EndpointKind } from "../../config/endpointOverrides"
import { reloadPage } from "../../platform/storage/pageExit"
import { EndpointFields, defaultHost, useEndpointEditor } from "./endpointsEditor"
import { Modal } from "./Modal"
import copy from "./EndpointsModal.copy"

export { customEndpointsLabel } from "./endpointsEditor"

const CONFIG_KEYS = { node: "nodeUrl", l1Rpc: "l1RpcUrl", enclave: "enclaveUrl" } as const

type EndpointsModalProps = { config: WebWalletConfig; onClose: () => void; reload?: () => void }

export function EndpointsModal({
  session,
  ...props
}: EndpointsModalProps & { session: OpenSession }) {
  return <EndpointsDialog {...props} losesTransaction={useLeavingLosesTransaction(session)} />
}

export function PreWalletEndpointsModal(props: EndpointsModalProps) {
  return <EndpointsDialog {...props} losesTransaction={false} />
}

function EndpointsDialog({
  config,
  onClose,
  reload = () => void reloadPage(),
  losesTransaction,
}: EndpointsModalProps & { losesTransaction: boolean }) {
  const [saveError, setSaveError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const editor = useEndpointEditor({ onEdit: () => setSaveError(undefined) })
  const canSave = editor.dirty && editor.valid && !losesTransaction

  const defaults: Partial<Record<EndpointKind, string>> = {}
  for (const kind of Object.keys(CONFIG_KEYS) as (keyof typeof CONFIG_KEYS)[]) {
    const host = config.endpoints[kind].isDefault
      ? defaultHost(config[CONFIG_KEYS[kind]])
      : undefined
    if (host) defaults[kind] = host
  }

  const save = () => {
    if (!canSave) return
    setSaving(true)
    const result = editor.commit()
    if (result.ok) {
      reload()
      return
    }
    setSaveError(result.message)
    setSaving(false)
  }

  return (
    <Modal variant="create" label={copy.title} onClose={onClose} className="ww-feedback">
      <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
        {copy.title}
      </GradientText>
      <p className="ww-endpoints__intro">{copy.intro}</p>
      <div className="ww-feedback__body">
        <EndpointFields editor={editor} defaults={defaults} disabled={saving} />
        {losesTransaction && (
          <p className="ww-feedback__error" role="alert" data-testid="endpoints-busy">
            {copy.busy}
          </p>
        )}
        {saveError && (
          <p className="ww-feedback__error" role="alert" data-testid="endpoints-save-error">
            {saveError}
          </p>
        )}
      </div>
      <PrimaryGradientButton
        title={copy.save}
        isLoading={saving}
        isDisabled={!canSave}
        onClick={save}
      />
      <PrimaryGradientButton title={copy.cancel} buttonStyle="secondary" onClick={onClose} />
    </Modal>
  )
}
