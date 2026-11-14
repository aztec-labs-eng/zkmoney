/**
 * The endpoint editor both hosts share: the wallet's Endpoints sheet and the desktop launcher's
 * settings page, which runs without a booted wallet. So nothing here may read the wallet's config
 * or operation state; a host passes the chains it knows.
 */
import { Fragment, useState } from "react"
import { Icon } from "@obsidion/web-ds"
import { readChainId } from "../config/chainIdProbe"
import {
  chainsToProbe,
  checkChainOverrides,
  type ChainProbeFailure,
} from "../config/chainOverrideCheck"
import {
  readEndpointOverrides,
  sameOverrides,
  storableApiKey,
  storableOverride,
  tryNormalizeEndpoint,
  writeEndpointOverrides,
  type EndpointKind,
  type EndpointOverrides,
} from "../config/endpointOverrides"
import { fmt } from "../lib/fmt"
import copy from "./endpointsEditor.copy"

type Field = {
  kind: EndpointKind
  label: string
  /** The word after "Custom" in the Home pill and the Settings row. */
  short: string
  /** Shown when the host does not know the default's address. */
  placeholder: string
  hints: string[]
}

/** A chain the host lists for an RPC field of its own. */
export interface EditorChain {
  chainId: number
  name: string
}

const BUILT_IN = "Leave blank to use the address built into the app"
const CONFIGURED = "Leave blank to use the address in zk.money's configuration"

/** The node comes first, with its key; the old network's node follows it. */
const FIELDS: Field[] = [
  {
    kind: "node",
    label: "Aztec node URL",
    short: "node",
    placeholder: BUILT_IN,
    hints: [
      "How the wallet reads the Aztec Network and sends transactions. Any node serving the same network works.",
      "The node's operator sees your IP address and can tell which transactions your wallet sends and receives, but not what is in them.",
      "Switching starts a fresh sync of your history for this node. Your history on the default node is kept.",
    ],
  },
  {
    kind: "sourceNode",
    label: "Old network node URL",
    short: "old node",
    placeholder: CONFIGURED,
    hints: [
      "Only used to upgrade funds from the old network: how the wallet reads the version being retired. Any node serving that network works.",
      "Switching starts a fresh sync of your history on the old network for this node.",
    ],
  },
  {
    kind: "l1Rpc",
    label: "Ethereum RPC URL",
    short: "RPC",
    placeholder: BUILT_IN,
    hints: [
      "How the wallet reads Ethereum. Any provider's endpoint works, including one you pay for.",
    ],
  },
  {
    kind: "enclave",
    label: "Enclave URL",
    short: "enclave",
    placeholder: CONFIGURED,
    hints: [
      "The Oxide enclave that co-signs your sends and withdrawals. Any registered enclave works.",
    ],
  },
]

const INVALID_URL = "Enter a full http(s) URL, with no username or password."
const INVALID_ENCLAVE = "Enter the enclave's origin only: no query, fragment or /rpc."
const KEY_WITHOUT_NODE = "Enter the node URL this key is for."
const INVALID_KEY = "Enter the key as issued: no spaces, at most 512 characters."
const REFUSED = "Couldn't save: this browser refused the write."
const CHANGED = "Another tab changed the endpoints. Close this and open it again to edit them."

type Values = Record<EndpointKind, string> & {
  nodeApiKey: string
  /** By chain id: each listed chain, plus stored ones it does not list, kept as they are. */
  chains: Record<number, string>
}

/**
 * "Custom node, RPC" for the Home pill and the Settings row; undefined when every endpoint is the
 * default. A kind the config does not report counts as the default.
 */
export function customEndpointsLabel(
  endpoints: Partial<Record<EndpointKind, { isDefault: boolean }>>,
  chains: readonly { name: string; isDefault: boolean }[] = [],
): string | undefined {
  const custom = [
    ...FIELDS.filter((f) => endpoints[f.kind]?.isDefault === false).map((f) => f.short),
    ...chains.filter((c) => !c.isDefault).map((c) => fmt(copy.chainShort, { chain: c.name })),
  ]
  return custom.length ? `Custom ${custom.join(", ")}` : undefined
}

/** The host of a default URL, for a placeholder; undefined when it is not an absolute URL. */
export function defaultHost(url: string): string | undefined {
  const normalized = tryNormalizeEndpoint(url)
  return normalized ? new URL(normalized).host : undefined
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

function probeMessage({ chain, ...failure }: ChainProbeFailure<EditorChain>): string {
  if (failure.reason === "unreachable") return copy.unreachable
  return fmt(copy.wrongChain, {
    found: failure.found,
    chain: chain.name,
    expected: chain.chainId,
  })
}

const valuesOf = (stored: EndpointOverrides, chains: readonly EditorChain[]): Values => ({
  node: stored.node ?? "",
  sourceNode: stored.sourceNode ?? "",
  l1Rpc: stored.l1Rpc ?? "",
  enclave: stored.enclave ?? "",
  nodeApiKey: stored.nodeApiKey ?? "",
  chains: {
    ...stored.chains,
    ...Object.fromEntries(chains.map((c) => [c.chainId, stored.chains?.[c.chainId] ?? ""])),
  },
})

export type EndpointCommit =
  | { ok: true }
  | { ok: false; reason: "invalid" | "changed" | "storage"; message: string }

export type EndpointEditor = ReturnType<typeof useEndpointEditor>

/**
 * The editor's state over the saved record. `commit` asks each new chain RPC its chain id, then
 * writes only when something changed and then treats what it wrote as the saved record, so
 * pressing save again is not refused as another tab's change. A write whose read-back fails keeps
 * the old record as the baseline: what is stored is unknown until the record is read again.
 */
export function useEndpointEditor({
  onEdit,
  chains = [],
}: { onEdit?: () => void; chains?: readonly EditorChain[] } = {}) {
  const [baseline, setBaseline] = useState<EndpointOverrides>(readEndpointOverrides)
  const [values, setValues] = useState<Values>(() => valuesOf(baseline, chains))
  const [keyTyped, setKeyTyped] = useState(false)
  // What the last save's probes refused, until the next edit.
  const [probeErrors, setProbeErrors] = useState<Partial<Record<number, string>>>({})

  const typed = (kind: EndpointKind) => values[kind].trim()
  const typedChain = (chainId: number) => (values.chains[chainId] ?? "").trim()
  // The saved key belongs to the saved node: until a key is typed here, no other URL gets it.
  const savedNode =
    tryNormalizeEndpoint(typed("node")) === tryNormalizeEndpoint(baseline.node ?? "")
  const apiKey = keyTyped ? values.nodeApiKey : savedNode ? baseline.nodeApiKey ?? "" : ""
  const keyWithheld = !keyTyped && !savedNode && baseline.nodeApiKey !== undefined
  const chainInvalid = (chainId: number) => invalidReason("l1Rpc", typedChain(chainId))
  const errors = {
    ...(Object.fromEntries(
      FIELDS.map((field) => [field.kind, invalidReason(field.kind, typed(field.kind))]),
    ) as Record<EndpointKind, string | undefined>),
    chains: Object.fromEntries(
      chains.map((c) => [c.chainId, chainInvalid(c.chainId) ?? probeErrors[c.chainId]]),
    ) as Partial<Record<number, string>>,
  }
  const keyError = invalidKeyReason(apiKey.trim(), typed("node"))
  const valid =
    keyError === undefined &&
    FIELDS.every((field) => !errors[field.kind]) &&
    chains.every((c) => chainInvalid(c.chainId) === undefined)
  const dirty =
    FIELDS.some((field) => typed(field.kind) !== (baseline[field.kind] ?? "")) ||
    apiKey.trim() !== (baseline.nodeApiKey ?? "") ||
    chains.some((c) => typedChain(c.chainId) !== (baseline.chains?.[c.chainId] ?? ""))

  const edit = (next: Partial<Values>) => {
    if (next.nodeApiKey !== undefined) setKeyTyped(true)
    setValues((prev) => ({ ...prev, ...next }))
    setProbeErrors({})
    onEdit?.()
  }
  const editChain = (chainId: number, value: string) =>
    edit({ chains: { ...values.chains, [chainId]: value } })

  // One write for the whole record: a refused save leaves storage as it was.
  const commit = async (): Promise<EndpointCommit> => {
    // Nothing to write, but a record another window changed since would otherwise stand unseen.
    if (!dirty) {
      return sameOverrides(readEndpointOverrides(), baseline)
        ? { ok: true }
        : { ok: false, reason: "changed", message: CHANGED }
    }
    const failures = await checkChainOverrides(
      chainsToProbe(chains, values.chains, baseline.chains),
      readChainId,
    )
    if (failures.length) {
      setProbeErrors(Object.fromEntries(failures.map((f) => [f.chain.chainId, probeMessage(f)])))
      return { ok: false, reason: "invalid", message: copy.checkFailed }
    }
    const result = writeEndpointOverrides({ ...values, nodeApiKey: apiKey }, baseline)
    if (result.ok) {
      const saved = readEndpointOverrides()
      setBaseline(saved)
      setValues(valuesOf(saved, chains))
      setKeyTyped(false)
      return { ok: true }
    }
    if (result.reason === "invalid") {
      return {
        ok: false,
        reason: "invalid",
        message: result.kind === "nodeApiKey" ? INVALID_KEY : INVALID_URL,
      }
    }
    return {
      ok: false,
      reason: result.reason,
      message: result.reason === "changed" ? CHANGED : REFUSED,
    }
  }

  return {
    values,
    apiKey,
    keyWithheld,
    baseline,
    chains,
    errors,
    keyError,
    valid,
    dirty,
    edit,
    editChain,
    commit,
  }
}

/** One URL field: its label row with the reset to the default, the input, its error and hints. */
function UrlField({
  id,
  label,
  placeholder,
  value,
  error,
  hints,
  disabled,
  resettable,
  onChange,
  onReset,
}: {
  id: string
  label: string
  placeholder: string
  value: string
  error: string | undefined
  hints: readonly string[]
  disabled: boolean
  resettable: boolean
  onChange: (value: string) => void
  onReset: () => void
}) {
  return (
    <div className="ww-endpoints__field">
      <div className="ww-endpoints__label-row">
        <label htmlFor={id}>{label}</label>
        {resettable && (
          <button
            type="button"
            className="zkm-btn-reset ww-endpoints__use-default"
            disabled={disabled}
            onClick={onReset}
          >
            Use default
          </button>
        )}
      </div>
      <input
        id={id}
        type="url"
        className="ww-endpoints__input"
        placeholder={placeholder}
        value={value}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        disabled={disabled}
        aria-invalid={error !== undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      {error && (
        <p className="ww-endpoints__error" role="alert">
          {error}
        </p>
      )}
      {hints.map((hint) => (
        <p key={hint} className="ww-endpoints__note">
          <Icon name="info-circle" size={14} color="var(--text-secondary)" />
          <span>{hint}</span>
        </p>
      ))}
    </div>
  )
}

/**
 * The fields, the editor's chains behind a toggle after the L1 RPC. `defaults` and `chainDefaults`
 * hold the host of each default the wallet dials, for its placeholder; a kind or chain they lack
 * shows the fixed text instead.
 */
export function EndpointFields({
  editor,
  defaults = {},
  chainDefaults = {},
  disabled = false,
}: {
  editor: EndpointEditor
  defaults?: Partial<Record<EndpointKind, string>>
  chainDefaults?: Partial<Record<number, string>>
  disabled?: boolean
}) {
  const { values, apiKey, keyWithheld, baseline, chains, errors, keyError, edit, editChain } =
    editor
  const placeholderOf = (host: string | undefined, fixed: string) =>
    host ? `Default: ${host}` : fixed
  // Collapsed unless a chain has a saved override; an error keeps the group open.
  const [chainsOpen, setChainsOpen] = useState(() =>
    chains.some((c) => baseline.chains?.[c.chainId] !== undefined),
  )
  const chainErrorShown = chains.some((c) => errors.chains[c.chainId] !== undefined)
  const chainsShown = chainsOpen || chainErrorShown
  return (
    <>
      {FIELDS.map((field) => (
        <Fragment key={field.kind}>
          <UrlField
            id={`endpoint-${field.kind}`}
            label={field.label}
            placeholder={placeholderOf(defaults[field.kind], field.placeholder)}
            value={values[field.kind]}
            error={errors[field.kind]}
            hints={field.hints}
            disabled={disabled}
            resettable={baseline[field.kind] !== undefined && values[field.kind] !== ""}
            onChange={(value) => edit({ [field.kind]: value })}
            // The node's key goes with it.
            onReset={() =>
              edit(field.kind === "node" ? { node: "", nodeApiKey: "" } : { [field.kind]: "" })
            }
          />
          {field.kind === "node" && (
            <div className="ww-endpoints__field">
              <div className="ww-endpoints__label-row">
                <label htmlFor="endpoint-nodeApiKey">Aztec node API key</label>
              </div>
              {/* CSS-masked, not type="password", so password managers leave it alone. */}
              <input
                id="endpoint-nodeApiKey"
                type="text"
                className="ww-endpoints__input ww-endpoints__input--secret"
                placeholder="Leave blank if your node needs no key"
                value={apiKey}
                autoComplete="off"
                data-1p-ignore
                data-lpignore="true"
                data-bwignore="true"
                data-form-type="other"
                autoCapitalize="none"
                spellCheck={false}
                disabled={disabled}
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
                <span>Only needed if the node above asks for one.</span>
              </p>
            </div>
          )}
          {field.kind === "l1Rpc" && chains.length > 0 && (
            <>
              <button
                type="button"
                className="zkm-btn-reset ww-endpoints__use-default ww-endpoints__toggle"
                aria-expanded={chainsShown}
                disabled={disabled || chainErrorShown}
                onClick={() => setChainsOpen(!chainsShown)}
              >
                {chainsShown ? copy.hideChains : copy.showChains}
              </button>
              {chainsShown && (
                <>
                  {chains.map((chain) => (
                    <UrlField
                      key={chain.chainId}
                      id={`endpoint-chain-${chain.chainId}`}
                      label={fmt(copy.chainLabel, { chain: chain.name })}
                      placeholder={placeholderOf(chainDefaults[chain.chainId], CONFIGURED)}
                      value={values.chains[chain.chainId] ?? ""}
                      error={errors.chains[chain.chainId]}
                      hints={[]}
                      disabled={disabled}
                      resettable={
                        baseline.chains?.[chain.chainId] !== undefined &&
                        values.chains[chain.chainId] !== ""
                      }
                      onChange={(value) => editChain(chain.chainId, value)}
                      onReset={() => editChain(chain.chainId, "")}
                    />
                  ))}
                </>
              )}
            </>
          )}
        </Fragment>
      ))}
    </>
  )
}
