import { useState } from "react"
import { GradientText, PrimaryGradientButton } from "@obsidion/web-ds"
import type { WebWalletConfig } from "../config/env"
import { useLeavingLosesTransaction } from "../features/operations/operations"
import type { EndpointKind } from "../config/endpointOverrides"
import { reloadPage } from "../platform/storage/walletStorage"
import {
  EndpointFields,
  customEndpointsLabel,
  defaultHost,
  useEndpointEditor,
} from "./endpointsEditor"
import { Modal } from "./Modal"
import copy from "./EndpointsModal.copy"

/** The config field each dialed default comes from; the old network's node shows no host. */
const CONFIG_KEYS = { node: "nodeUrl", l1Rpc: "l1RpcUrl", enclave: "enclaveUrl" } as const
const BUSY =
  "A transaction is still being sent, and saving reloads the wallet. Wait for it to finish."

type EndpointsModalProps = { config: WebWalletConfig; onClose: () => void; reload?: () => void }

/** "Custom node, Base RPC" for a booted config's Home pill and Settings row. */
export function customEndpointsLabelFor(
  config: Pick<WebWalletConfig, "endpoints" | "chains" | "chainEndpoints">,
): string | undefined {
  return customEndpointsLabel(
    config.endpoints,
    config.chains.map((c) => ({
      name: c.name,
      isDefault: config.chainEndpoints[c.chainId]?.isDefault !== false,
    })),
  )
}

/**
 * Edits the node (with its API key), L1 RPC, listed chain RPC and enclave overrides for this
 * browser. Only a new chain RPC is probed here, for its chain id, since nothing checks it later;
 * the boot gate checks the node against the RPC after the reload, and the enclave is checked
 * against L1 on first use.
 */
export function EndpointsModal(props: EndpointsModalProps) {
  // Read live: the block lifts by itself once the transaction settles.
  return <EndpointsDialog {...props} losesTransaction={useLeavingLosesTransaction()} />
}

/** For a boot that failed before the wallet opened: nothing can be sending. */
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
  const editor = useEndpointEditor({
    onEdit: () => setSaveError(undefined),
    chains: config.chains,
  })
  const canSave = editor.dirty && editor.valid && !losesTransaction

  // A custom URL hides the default it replaced.
  const defaults: Partial<Record<EndpointKind, string>> = {}
  for (const kind of Object.keys(CONFIG_KEYS) as (keyof typeof CONFIG_KEYS)[]) {
    const host = config.endpoints[kind].isDefault
      ? defaultHost(config[CONFIG_KEYS[kind]])
      : undefined
    if (host) defaults[kind] = host
  }
  const chainDefaults: Partial<Record<number, string>> = {}
  for (const chain of config.chains) {
    const host = config.chainEndpoints[chain.chainId]?.isDefault
      ? defaultHost(chain.rpcUrl)
      : undefined
    if (host) chainDefaults[chain.chainId] = host
  }

  const save = async () => {
    if (!canSave) return
    setSaving(true)
    const result = await editor.commit()
    if (result.ok) {
      reload()
      return
    }
    setSaveError(result.message)
    setSaving(false)
  }

  return (
    <Modal variant="create" label="Endpoints" onClose={onClose} className="ww-feedback">
      <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
        Endpoints
      </GradientText>
      <p className="ww-endpoints__intro">Leave a field empty to use the default.</p>
      <div className="ww-feedback__body">
        <EndpointFields
          editor={editor}
          defaults={defaults}
          chainDefaults={chainDefaults}
          disabled={saving}
        />
        {losesTransaction && (
          <p className="ww-feedback__error" role="alert" data-testid="endpoints-busy">
            {BUSY}
          </p>
        )}
        {saveError && (
          <p className="ww-feedback__error" role="alert" data-testid="endpoints-save-error">
            {saveError}
          </p>
        )}
      </div>
      <PrimaryGradientButton
        title="Save & reload"
        isLoading={saving}
        isDisabled={!canSave}
        onClick={() => void save()}
      />
      <PrimaryGradientButton title={copy.cancel} buttonStyle="secondary" onClick={onClose} />
    </Modal>
  )
}
