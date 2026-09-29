import { Fragment, useState } from "react"
import { GradientText, Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig, type WebWalletConfig } from "../config/env"
import { useLeavingLosesTransaction } from "../features/operations/operations"
import {
  readEndpointOverrides,
  storableApiKey,
  storableOverride,
  tryNormalizeEndpoint,
  writeEndpointOverrides,
  type EndpointKind,
  type EndpointOverrides,
} from "../config/endpointOverrides"
import { reloadPage } from "../platform/storage/walletStorage"
import { Modal } from "./Modal"

type Field = {
  kind: EndpointKind
  label: string
  /** The word after "Custom" in the Home pill and the Settings row. */
  short: string
  configKey: "nodeUrl" | "l1RpcUrl" | "enclaveUrl"
  hints: string[]
}

/** Labels match the desktop launcher's settings page; the node comes first. */
const FIELDS: Field[] = [
  {
    kind: "node",
    label: "Aztec node URL",
    short: "node",
    configKey: "nodeUrl",
    hints: [
      "The node's operator sees your IP address and can tell which transactions your wallet sends and receives, but not what is in them.",
      "Switching starts a fresh sync of your history for this node. Your history on the default node is kept.",
    ],
  },
  {
    kind: "l1Rpc",
    label: "Ethereum RPC URL",
    short: "RPC",
    configKey: "l1RpcUrl",
    hints: ["The wallet checks the node against this RPC, so it must be one you trust."],
  },
  {
    kind: "enclave",
    label: "Enclave URL",
    short: "enclave",
    configKey: "enclaveUrl",
    hints: [
      "Its origin only; the wallet adds /rpc. A self-hosted enclave must be registered on L1 and serve permissive CORS headers.",
    ],
  },
]

const INVALID_URL = "Enter a full http(s) URL, with no username or password."
const INVALID_ENCLAVE = "Enter the enclave's origin only: no query, fragment or /rpc."
const KEY_WITHOUT_NODE = "Enter the node URL this key is for."
const INVALID_KEY = "Enter the key as issued: no spaces, at most 512 characters."
const REFUSED = "Couldn't save: this browser refused the write."
const CHANGED = "Another tab changed the endpoints. Close this and open it again to edit them."
const BUSY =
  "A transaction is still being sent, and saving reloads the wallet. Wait for it to finish."

type Values = Record<EndpointKind, string> & { nodeApiKey: string }

/** "Custom node, RPC" for the Home pill and the Settings row; undefined when every endpoint is the default. */
export function customEndpointsLabel(endpoints: WebWalletConfig["endpoints"]): string | undefined {
  const custom = FIELDS.filter((field) => !endpoints[field.kind].isDefault).map((f) => f.short)
  return custom.length ? `Custom ${custom.join(", ")}` : undefined
}

/** The default's host while it is what the wallet dials; a custom URL hides what it replaced. */
function placeholder(config: WebWalletConfig, field: Field): string {
  const url = config.endpoints[field.kind].isDefault
    ? tryNormalizeEndpoint(config[field.configKey])
    : undefined
  return url ? `Default: ${new URL(url).host}` : "Default"
}

/** Why a typed value cannot be stored, by the same rules the store applies; undefined when it can. */
function invalidReason(kind: EndpointKind, value: string): string | undefined {
  if (value === "") return undefined
  if (tryNormalizeEndpoint(value) === undefined) return INVALID_URL
  if (storableOverride(kind, value) === undefined) return INVALID_ENCLAVE
  return undefined
}

/** A key is stored only beside the node URL it is for. */
function invalidKeyReason(key: string, node: string): string | undefined {
  if (key === "") return undefined
  if (node === "") return KEY_WITHOUT_NODE
  return storableApiKey(key) === undefined ? INVALID_KEY : undefined
}

type EndpointsModalProps = { onClose: () => void; reload?: () => void }

/**
 * Edits the node (with its API key), L1 RPC and enclave overrides for this browser. Nothing is
 * probed here: the boot gate checks the node against the RPC after the reload, and the enclave is
 * checked against L1 on first use.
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
  onClose,
  reload = () => void reloadPage(),
  losesTransaction,
}: EndpointsModalProps & { losesTransaction: boolean }) {
  const config = getConfig()
  const [stored] = useState<EndpointOverrides>(readEndpointOverrides)
  const [values, setValues] = useState<Values>(() => ({
    node: stored.node ?? "",
    l1Rpc: stored.l1Rpc ?? "",
    enclave: stored.enclave ?? "",
    nodeApiKey: stored.nodeApiKey ?? "",
  }))
  const [keyTyped, setKeyTyped] = useState(false)
  const [saveError, setSaveError] = useState<string>()
  const [saving, setSaving] = useState(false)

  const typed = (kind: EndpointKind) => values[kind].trim()
  // The saved key belongs to the saved node: until a key is typed here, no other URL gets it.
  const savedNode = tryNormalizeEndpoint(typed("node")) === tryNormalizeEndpoint(stored.node ?? "")
  const apiKey = keyTyped ? values.nodeApiKey : savedNode ? stored.nodeApiKey ?? "" : ""
  const keyWithheld = !keyTyped && !savedNode && stored.nodeApiKey !== undefined
  const changed = FIELDS.filter((field) => typed(field.kind) !== (stored[field.kind] ?? ""))
  const keyChanged = apiKey.trim() !== (stored.nodeApiKey ?? "")
  const keyError = invalidKeyReason(apiKey.trim(), typed("node"))
  const canSave =
    (changed.length > 0 || keyChanged) &&
    !losesTransaction &&
    keyError === undefined &&
    !changed.some((field) => invalidReason(field.kind, typed(field.kind)) !== undefined)

  const edit = (next: Partial<Values>) => {
    if (next.nodeApiKey !== undefined) setKeyTyped(true)
    setValues((prev) => ({ ...prev, ...next }))
    setSaveError(undefined)
  }

  // One write for all three fields: a refused save leaves storage as the last reload booted on.
  const save = () => {
    if (!canSave) return
    setSaving(true)
    const result = writeEndpointOverrides({ ...values, nodeApiKey: apiKey }, stored)
    if (result.ok) {
      reload()
      return
    }
    setSaveError(
      result.reason === "storage"
        ? REFUSED
        : result.reason === "changed"
        ? CHANGED
        : result.kind === "nodeApiKey"
        ? INVALID_KEY
        : INVALID_URL,
    )
    setSaving(false)
  }

  return (
    <Modal variant="create" label="Endpoints" onClose={onClose} className="ww-feedback">
      <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
        Endpoints
      </GradientText>
      <p className="ww-endpoints__intro">Leave a field empty to use the default.</p>
      <div className="ww-feedback__body">
        {FIELDS.map((field) => {
          const id = `endpoint-${field.kind}`
          const error = invalidReason(field.kind, typed(field.kind))
          return (
            <Fragment key={field.kind}>
              <div className="ww-endpoints__field">
                <div className="ww-endpoints__label-row">
                  <label htmlFor={id}>{field.label}</label>
                  {stored[field.kind] !== undefined && values[field.kind] !== "" && (
                    <button
                      type="button"
                      className="zkm-btn-reset ww-endpoints__use-default"
                      // The node's key goes with it.
                      onClick={() =>
                        edit(
                          field.kind === "node"
                            ? { node: "", nodeApiKey: "" }
                            : { [field.kind]: "" },
                        )
                      }
                    >
                      Use default
                    </button>
                  )}
                </div>
                <input
                  id={id}
                  type="url"
                  className="ww-endpoints__input"
                  placeholder={placeholder(config, field)}
                  value={values[field.kind]}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  disabled={saving}
                  aria-invalid={error !== undefined}
                  onChange={(e) => edit({ [field.kind]: e.target.value })}
                />
                {error && (
                  <p className="ww-endpoints__error" role="alert">
                    {error}
                  </p>
                )}
                {field.hints.map((hint) => (
                  <p key={hint} className="ww-endpoints__note">
                    <Icon name="info-circle" size={14} color="var(--text-secondary)" />
                    <span>{hint}</span>
                  </p>
                ))}
              </div>
              {field.kind === "node" && (
                <div className="ww-endpoints__field">
                  <div className="ww-endpoints__label-row">
                    <label htmlFor="endpoint-nodeApiKey">Node API key</label>
                  </div>
                  {/* CSS-masked, not type="password", so password managers leave it alone. */}
                  <input
                    id="endpoint-nodeApiKey"
                    type="text"
                    className="ww-endpoints__input ww-endpoints__input--secret"
                    placeholder="Optional"
                    value={apiKey}
                    autoComplete="off"
                    data-1p-ignore
                    data-lpignore="true"
                    data-bwignore="true"
                    data-form-type="other"
                    autoCapitalize="none"
                    spellCheck={false}
                    disabled={saving}
                    aria-invalid={keyError !== undefined}
                    onChange={(e) => edit({ nodeApiKey: e.target.value })}
                  />
                  {keyError && (
                    <p className="ww-endpoints__error" role="alert">
                      {keyError}
                    </p>
                  )}
                  {keyWithheld && (
                    <p className="ww-endpoints__note" data-testid="endpoints-key-withheld">
                      <Icon name="info-circle" size={14} color="var(--text-secondary)" />
                      <span>
                        The saved key was for the previous node, so it is not sent to this one.
                      </span>
                    </p>
                  )}
                  <p className="ww-endpoints__note">
                    <Icon name="info-circle" size={14} color="var(--text-secondary)" />
                    <span>Sent only to the node above, as its x-api-key header.</span>
                  </p>
                </div>
              )}
            </Fragment>
          )
        })}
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
        onClick={save}
      />
      <PrimaryGradientButton title="Cancel" buttonStyle="dark" onClick={onClose} />
    </Modal>
  )
}
