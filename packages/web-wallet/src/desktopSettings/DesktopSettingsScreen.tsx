import { useState, type ReactNode } from "react"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import type { Network } from "@obsidion/core/constants"
import { bestEffort } from "@obsidion/core/errors"
import { tryNormalizeEndpoint } from "../config/endpointOverrides"
import { assertHostProfileUrl, parseNetwork } from "../config/profilePolicy"
import { formatLocalDate, formatUtcDate } from "../lib/date"
import { fmt } from "../lib/fmt"
import { EndpointFields, useEndpointEditor } from "../ui/parts/endpointsEditor"
import {
  readDesktopSettingsState,
  type ConfigKey,
  type ConfigValues,
  type DesktopSettingsState,
} from "./state"
import { useDomEffect } from "../ui/parts/useDomEffect"
import copy from "./DesktopSettingsScreen.copy"

const ENV_NAMES: Record<ConfigKey, string> = {
  configProfileUrl: "OBSIDION_CONFIG_PROFILE_URL",
  bootFromBakedProfile: "OBSIDION_BOOT_FROM_BAKED_PROFILE",
}
// The launcher answers on loopback; a request still open after this counts as unanswered.
const REQUEST_TIMEOUT_MS = 15_000

type Status = { tone: "error" | "info"; text: string }
type Answer = { ok: true; status?: string } | { ok: false; error: string } | "no-answer"

/** Why the launcher or the wallet would refuse this URL; undefined when neither would. */
function profileUrlError(url: string, shipped: boolean, network: Network): string | undefined {
  if (url === "") return undefined
  if (tryNormalizeEndpoint(url) === undefined) return copy.notHttp
  // The switch starts the wallet without fetching, so the URL goes unused.
  if (shipped) return undefined
  try {
    assertHostProfileUrl(url, network)
  } catch {
    return copy.wrongShape
  }
  return undefined
}

function EnvWarning({ name }: { name: string }) {
  return (
    <p className="ww-dsettings__hint ww-dsettings__hint--err">
      The <code>{name}</code> environment variable is set and overrides whatever is saved here.
    </p>
  )
}

function Banner({ info, children }: { info?: boolean; children: ReactNode }) {
  return (
    <div
      className={info ? "ww-dsettings__banner ww-dsettings__banner--info" : "ww-dsettings__banner"}
    >
      {children}
    </div>
  )
}

function banners(state: DesktopSettingsState, shippedOn: boolean): ReactNode[] {
  const out: ReactNode[] = []
  for (const [i, problem] of state.problems.entries()) {
    out.push(
      <Banner key={`problem-${i}`}>
        {problem.key === null ? (
          fmt(copy.problems.unreadable, { message: problem.message })
        ) : problem.source === "env" ? (
          <>
            The <code>{ENV_NAMES[problem.key]}</code> environment variable holds an invalid value
            and was ignored: {problem.message}.
          </>
        ) : (
          fmt(copy.problems.invalid, { message: problem.message })
        )}
      </Banner>,
    )
  }
  const probe = state.profileProbe
  if (!probe) return out
  // Names whatever served the configuration, so the copy stays true under an override.
  const source = probe.overridden
    ? "The configuration URL you set"
    : "zk.money's configuration service"
  const shipped = <strong>Shipped configuration</strong>
  if (probe.state === "rejected" && shippedOn) {
    out.push(
      <Banner info key="probe">
        {source} did not provide a usable configuration when the app started ({probe.detail}). It is
        being ignored while {shipped} is on, and the wallet is running on the shipped copy.
      </Banner>,
    )
  } else if (probe.state === "rejected" && probe.overridden) {
    out.push(
      <Banner key="probe">
        {source} did not provide a usable configuration when the app started ({probe.detail}), so
        the wallet cannot start. Correct or clear the URL below and relaunch.
      </Banner>,
    )
  } else if (probe.state === "rejected") {
    out.push(
      <Banner key="probe">
        {source} did not provide a usable configuration when the app started ({probe.detail}), so
        the wallet cannot start. First check for a newer release of zk.money Desktop: this is what
        an out-of-date app sees once zk.money has moved on. If there is none because zk.money has
        shut down, turn on {shipped} below and relaunch.
      </Banner>,
    )
  } else if (probe.state === "unreachable" && !state.profile.baked) {
    out.push(
      <Banner key="probe">
        {source} could not be reached when the app started ({probe.detail}), and this build carries
        no shipped configuration to fall back on. The wallet cannot start until it answers.
      </Banner>,
    )
  } else if (probe.state === "unreachable" && probe.bakedExpired && !shippedOn) {
    out.push(
      <Banner key="probe">
        {source} could not be reached when the app started ({probe.detail}), and the shipped copy
        has expired, so the wallet cannot start on its own. Check for a newer release of zk.money
        Desktop.
      </Banner>,
    )
  } else if (probe.state === "ok" && shippedOn) {
    out.push(
      <Banner info key="probe">
        {source} answered normally when the app started. Turn {shipped} off and relaunch to go back
        to it.
      </Banner>,
    )
  }
  return out
}

/**
 * The desktop launcher's settings page: the wallet's endpoint editor above the configuration
 * setting the launcher keeps. It runs without a booted wallet, so it opens when the wallet cannot
 * start. Saving posts the configuration first (the step that can fail on the far side), then
 * writes the endpoint record, then asks for the relaunch; each step that succeeds is not repeated.
 */
export function DesktopSettingsScreen({
  state = readDesktopSettingsState(),
  network = parseNetwork(import.meta.env.VITE_NETWORK),
}: {
  state?: DesktopSettingsState | null
  network?: Network
}) {
  if (!state) {
    return (
      <main className="ww-dsettings">
        <h1>{copy.title}</h1>
        <p data-testid="dsettings-missing">{copy.missing}</p>
      </main>
    )
  }
  return <SettingsForm state={state} network={network} />
}

function SettingsForm({ state, network }: { state: DesktopSettingsState; network: Network }) {
  const [status, setStatus] = useState<Status>()
  const editor = useEndpointEditor({ onEdit: () => setStatus(undefined) })
  const [url, setUrl] = useState(state.values.configProfileUrl ?? "")
  const [shipped, setShipped] = useState(state.values.bootFromBakedProfile === true)
  const [saved, setSaved] = useState({ url, shipped })
  // Saving rewrites a settings file the launcher could not use, as its banner promises.
  const [repair, setRepair] = useState(state.problems.some((p) => p.source !== "env"))
  const [busy, setBusy] = useState(false)
  const [relaunching, setRelaunching] = useState(false)
  // A reset saves the defaults even where the fields already showed them: another window may have
  // saved since this one opened.
  const [resetAsked, setResetAsked] = useState(false)

  const typedUrl = url.trim()
  // A URL is checked once this page would put it to use: typed here, or brought back by turning the
  // switch off. One the launcher already runs on (an environment value among them) is its to report.
  const urlActivated = typedUrl !== saved.url || (saved.shipped && !shipped)
  const urlError = urlActivated ? profileUrlError(typedUrl, shipped, network) : undefined
  const configChanged = repair || resetAsked || typedUrl !== saved.url || shipped !== saved.shipped
  const baked = state.profile.baked
  const canSave = editor.valid && urlError === undefined && !busy && !relaunching

  // Closing the page mid-save would leave it half done with nobody told.
  useDomEffect(() => {
    if (!busy) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [busy])

  const post = async (path: string, body: Partial<ConfigValues>): Promise<Answer> => {
    let response: Response
    try {
      response = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: state.token, ...body }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch {
      return "no-answer"
    }
    const payload = ((await bestEffort("unknown", response.json())) ?? {}) as {
      error?: string
      status?: string
    }
    if (!response.ok) return { ok: false, error: payload.error ?? response.statusText }
    return { ok: true, status: payload.status }
  }

  const save = async () => {
    if (!canSave) return
    setBusy(true)
    setStatus(undefined)
    const fail = (text: string) => {
      setStatus({ tone: "error", text })
      setBusy(false)
    }
    let configPosted = false
    if (configChanged) {
      const answer = await post("/desktop-settings/save", {
        configProfileUrl: typedUrl,
        bootFromBakedProfile: shipped,
      })
      if (answer === "no-answer") {
        return fail(copy.status.notSaved)
      }
      if (!answer.ok) return fail(answer.error)
      setSaved({ url: typedUrl, shipped })
      setRepair(false)
      setResetAsked(false)
      configPosted = true
    }
    const committed = editor.commit()
    if (!committed.ok) {
      const lead = configPosted ? "The configuration was saved, but the endpoints" : "The endpoints"
      if (committed.reason === "changed") {
        return fail(
          `${lead} were not: another window changed them. Reopen this page to review them.`,
        )
      }
      if (committed.reason === "storage") {
        return fail(`${lead} could not be confirmed saved. Reopen this page to check them.`)
      }
      return fail(committed.message)
    }
    const relaunch = await post("/desktop-settings/relaunch", {})
    if (relaunch === "no-answer" || !relaunch.ok) {
      return fail(copy.status.relaunchFailed)
    }
    setRelaunching(true)
    setBusy(false)
    setStatus({
      tone: "info",
      text:
        relaunch.status === "already-relaunching"
          ? copy.status.alreadyRelaunching
          : copy.status.relaunching,
    })
  }

  // Clears the fields only; nothing is stored until Save & relaunch.
  const reset = () => {
    editor.edit({ node: "", nodeApiKey: "", sourceNode: "", l1Rpc: "", enclave: "" })
    setUrl("")
    setShipped(false)
    setResetAsked(true)
  }

  return (
    <main className="ww-dsettings">
      <h1>{copy.title}</h1>
      {banners(state, saved.shipped)}
      <p>{copy.intro}</p>

      <EndpointFields editor={editor} disabled={busy || relaunching} />

      <h2>{copy.contracts.title}</h2>
      <p className="ww-dsettings__hint">{copy.contracts.hint}</p>
      <div className="ww-dsettings__tablewrap">
        <table className="ww-dsettings__table">
          <tbody>
            <tr>
              <td>{copy.table.built}</td>
              <td>{state.builtAt ? formatUtcDate(state.builtAt) : copy.table.unknown}</td>
            </tr>
            <tr>
              <td>{copy.table.shipped}</td>
              <td>
                {baked
                  ? `version ${baked.current}, published ${formatUtcDate(baked.publishedAt)}` +
                    (baked.expiresAt ? `, expires ${formatLocalDate(baked.expiresAt)}` : "")
                  : copy.table.noneShipped}
              </td>
            </tr>
            <tr>
              <td>{copy.table.inUse}</td>
              <td>
                {saved.shipped ? (
                  copy.table.shippedInUse
                ) : (
                  <>
                    <code>{state.profile.url ?? ""}</code>
                    {state.profile.overridden ? " (your override)" : ""}
                  </>
                )}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className="ww-endpoints__field">
        <label htmlFor="config-profile-url">{copy.url.label}</label>
        <input
          id="config-profile-url"
          type="url"
          className="ww-endpoints__input"
          placeholder={
            !state.profile.overridden && state.profile.url
              ? fmt(copy.url.defaultPlaceholder, { url: state.profile.url })
              : copy.url.placeholder
          }
          value={url}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          disabled={busy || relaunching}
          aria-invalid={urlError !== undefined}
          onChange={(e) => {
            setUrl(e.target.value)
            setStatus(undefined)
          }}
        />
        {urlError && (
          <p className="ww-endpoints__error" role="alert">
            {urlError}
          </p>
        )}
        <p className="ww-dsettings__hint">{copy.url.hint}</p>
        <div className="ww-dsettings__danger" data-testid="dsettings-fund-warning">
          <strong>{copy.url.danger.lead}</strong> {copy.url.danger.body}
          <br />
          <br />
          {copy.url.danger.never}
        </div>
        {state.sources.configProfileUrl === "env" && (
          <EnvWarning name={ENV_NAMES.configProfileUrl} />
        )}
        {shipped && typedUrl && (
          <p className="ww-dsettings__hint">
            Ignored while <strong>Shipped configuration</strong> is on, because that setting starts
            the wallet without fetching anything.
          </p>
        )}
      </div>

      <h3>{copy.shipped.title}</h3>
      <p className="ww-dsettings__hint">{copy.shipped.hint}</p>
      <label className="ww-dsettings__switch">
        <input
          type="checkbox"
          checked={shipped}
          disabled={!baked || busy || relaunching}
          onChange={(e) => {
            setShipped(e.target.checked)
            setStatus(undefined)
          }}
        />
        {copy.shipped.toggle}
      </label>
      <p className="ww-dsettings__hint ww-dsettings__hint--warn">
        {copy.shipped.onlyWhen}
        <br />
        {copy.shipped.newerRelease}
        <br />
        On the shipped copy the wallet uses the contracts from{" "}
        {baked ? formatUtcDate(baked.publishedAt) : "the release date"}. If zk.money has moved
        since, transactions may fail, deposits can land in a retired portal, and if those contracts
        were retired for a fault your funds could be exposed. Confirm through a source you trust
        before sending funds.
      </p>
      {state.sources.bootFromBakedProfile === "env" && (
        <EnvWarning name={ENV_NAMES.bootFromBakedProfile} />
      )}

      <div className="ww-dsettings__actions">
        <button
          type="button"
          className="zkm-btn-reset ww-dsettings__reset"
          disabled={busy || relaunching}
          onClick={reset}
        >
          {copy.reset}
        </button>
        <p className="ww-dsettings__hint">{copy.resetHint}</p>
        <PrimaryGradientButton
          title={copy.save}
          isLoading={busy}
          isDisabled={!canSave}
          onClick={() => void save()}
        />
        {status && (
          <p
            className={
              status.tone === "error"
                ? "ww-dsettings__status ww-dsettings__status--err"
                : "ww-dsettings__status"
            }
            role={status.tone === "error" ? "alert" : "status"}
            data-testid="dsettings-status"
          >
            {status.text}
          </p>
        )}
      </div>
    </main>
  )
}
