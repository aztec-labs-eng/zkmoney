import { useCallback, useEffect, useMemo, useState } from "react"
import type { CloudConsoleEnvironment, CloudConsoleSession } from "@obsidion/core/types"
import {
  CloudConsoleClient,
  CloudConsoleRequestError,
  useCloudConsoleResource,
} from "@obsidion/front-core/cloud-console"
import { Card, PrimaryGradientButton, ZkMoneyRoot } from "@obsidion/web-ds"
import { Icon } from "./Visuals"
import { ReportWorkspace } from "./ReportWorkspace"
import { Empty, Failure, Loading } from "./States"
import { readRoute as readCurrentRoute, routeUrl, useRoute, type Route } from "./navigation"

const publicClient = new CloudConsoleClient()

export function App() {
  const [expired, setExpired] = useState(false)
  const [signedOut, setSignedOut] = useState(false)
  const [retry, setRetry] = useState(0)
  const load = useCallback((signal: AbortSignal) => publicClient.session(signal), [])
  const session = useCloudConsoleResource(`session:${retry}`, load)
  const expire = useCallback(() => setExpired(true), [])
  const callbackError = new URLSearchParams(location.search).get("error")
  const loginError =
    session.status === "error" &&
    session.error instanceof CloudConsoleRequestError &&
    session.error.code === "forbidden"
      ? session.error
      : callbackError && ["forbidden", "unauthenticated", "unavailable"].includes(callbackError)
      ? new CloudConsoleRequestError(
          callbackError as "forbidden" | "unauthenticated" | "unavailable",
        )
      : undefined
  return (
    <ZkMoneyRoot flush className="cloud-console">
      <a className="skip-link" href="#reports-main">
        Skip to reports
      </a>
      {session.status === "ready" && !expired && !signedOut ? (
        <SignedIn session={session.data} expire={expire} onLogout={() => setSignedOut(true)} />
      ) : (
        <>
          <div className="brand standalone">
            <span className="brand-mark" aria-hidden="true">
              c
            </span>
            cloud-console
          </div>
          <main id="reports-main" className="login">
            <Card padding={32}>
              <p className="eyebrow">Staff access</p>
              <h1>{expired ? "Session expired" : signedOut ? "Signed out" : "cloud-console"}</h1>
              <p>Read original reports from the configured environments.</p>
              {session.status === "loading" && !expired && !signedOut ? (
                <Loading label="Checking your session…" />
              ) : session.status === "error" &&
                !(
                  session.error instanceof CloudConsoleRequestError &&
                  ["unauthenticated", "forbidden"].includes(session.error.code)
                ) ? (
                <Failure error={session.error} retry={() => setRetry((n) => n + 1)} />
              ) : (
                <>
                  {loginError && <Failure error={loginError} />}
                  <p className="muted">Use your aztec-labs.com Google Workspace account.</p>
                  <PrimaryGradientButton
                    title="Continue with Google"
                    onClick={() => {
                      location.assign(
                        `/auth/google?returnTo=${encodeURIComponent(routeUrl(readCurrentRoute()))}`,
                      )
                    }}
                  />
                </>
              )}
            </Card>
          </main>
        </>
      )}
    </ZkMoneyRoot>
  )
}

function SignedIn({
  session,
  expire,
  onLogout,
}: {
  session: CloudConsoleSession
  expire: () => void
  onLogout: () => void
}) {
  const [route, navigate] = useRoute()
  const [search, setSearch] = useState("")
  const [registryRevision, setRegistryRevision] = useState(0)
  const [logoutError, setLogoutError] = useState<unknown>()
  const [loggingOut, setLoggingOut] = useState(false)
  const client = useMemo(
    () => new CloudConsoleClient({ csrfToken: session.csrfToken, onSessionExpired: expire }),
    [session.csrfToken, expire],
  )
  const load = useCallback((signal: AbortSignal) => client.environments(signal), [client])
  const environments = useCloudConsoleResource(`environments:${registryRevision}`, load)
  useEffect(() => {
    const remaining = new Date(session.expiresAt).getTime() - Date.now()
    if (!Number.isFinite(remaining) || remaining <= 0) {
      expire()
      return
    }
    const timer = setTimeout(expire, Math.min(remaining, 2_147_483_647))
    return () => clearTimeout(timer)
  }, [session.expiresAt, expire])
  useEffect(() => {
    if (route.environment || route.invalid || environments.status !== "ready") return
    const selected =
      environments.data.find((env) => env.id === "staging" && env.availability === "ready") ??
      environments.data.find((env) => env.availability === "ready")
    if (selected) navigate({ ...route, environment: selected.id }, true)
  }, [environments, route, navigate])
  const selected =
    environments.status === "ready"
      ? environments.data.find((env) => env.id === route.environment)
      : undefined
  const logout = async () => {
    setLoggingOut(true)
    setLogoutError(undefined)
    try {
      await client.logout(new AbortController().signal)
      onLogout()
    } catch (error) {
      setLogoutError(error)
    } finally {
      setLoggingOut(false)
    }
  }
  return (
    <>
      <header className="topbar">
        <a href="/" className="brand">
          <span className="brand-mark" aria-hidden="true">
            c
          </span>
          cloud-console
        </a>
        <span className="breadcrumb">
          / <span>Reports</span>
        </span>
        <div className="environment-control" data-environment={selected?.id}>
          <label htmlFor="environment" className="sr-only">
            Environment
          </label>
          <span aria-hidden="true" className="environment-dot" />
          <select
            id="environment"
            value={route.environment ?? ""}
            onChange={(event) =>
              navigate({ environment: event.target.value, filters: route.filters })
            }
            disabled={environments.status !== "ready" || !environments.data.length}
          >
            {!selected && (
              <option value={route.environment ?? ""}>
                {route.environment ?? "Select an environment"}
              </option>
            )}
            {environments.status === "ready" &&
              environments.data.map((env) => (
                <option key={env.id} value={env.id}>
                  {env.label}
                  {env.availability !== "ready" ? ` · ${env.availability}` : ""}
                </option>
              ))}
          </select>
        </div>
        <details className="account-menu">
          <summary aria-label="Account menu">
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              aria-hidden="true"
            >
              <circle cx="12" cy="8" r="3" />
              <path d="M5 21v-2a7 7 0 0 1 14 0v2" />
            </svg>
          </summary>
          <div className="account-popover">
            <strong>Staff account</strong>
            <span className="muted">aztec-labs.com</span>
            <button onClick={logout} disabled={loggingOut}>
              {loggingOut ? "Signing out…" : "Sign out"}
            </button>
          </div>
        </details>
      </header>
      <div className="app-layout">
        <nav className="sidebar" aria-label="Main">
          <span className="eyebrow">Workspace</span>
          <a
            aria-current="page"
            href={routeUrl({ ...route, reportId: undefined })}
            onClick={(event) => {
              if (
                event.button === 0 &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.shiftKey &&
                !event.altKey
              ) {
                event.preventDefault()
                navigate({ ...route, reportId: undefined })
              }
            }}
          >
            <Icon name="report" /> Reports
          </a>
          <span className="sidebar-source">Original submissions</span>
          <p className="sidebar-footer">
            <Icon name="lock" />
            <br />
            aztec-labs.com
            <br />
            <span>Read-only access</span>
          </p>
        </nav>
        <main id="reports-main" className="main" data-detail={Boolean(route.reportId)}>
          {logoutError ? <Failure error={logoutError} retry={logout} /> : null}
          {environments.status === "loading" ? (
            <Loading label="Loading environments…" />
          ) : environments.status === "error" ? (
            <Failure error={environments.error} retry={() => setRegistryRevision((n) => n + 1)} />
          ) : !environments.data.length ? (
            <Empty title="No environments available">
              No environments are configured for this account.
            </Empty>
          ) : route.invalid ? (
            <Empty title="Page not found">Choose an environment to open its reports.</Empty>
          ) : !selected ? (
            <Empty
              title={route.environment ? "Environment not available" : "No ready environments"}
            >
              Choose an available environment above, or retry after its source recovers.
              <button className="inline-retry" onClick={() => setRegistryRevision((n) => n + 1)}>
                Reload environments
              </button>
            </Empty>
          ) : (
            <EnvironmentWorkspace
              key={selected.id}
              environment={selected}
              client={client}
              route={route}
              navigate={navigate}
              search={search}
              setSearch={setSearch}
              reload={() => setRegistryRevision((n) => n + 1)}
            />
          )}
        </main>
      </div>
    </>
  )
}

function EnvironmentWorkspace({
  environment,
  client,
  route,
  navigate,
  search,
  setSearch,
  reload,
}: {
  environment: CloudConsoleEnvironment
  client: CloudConsoleClient
  route: Route
  navigate: (route: Route, replace?: boolean) => void
  search: string
  setSearch: (search: string) => void
  reload: () => void
}) {
  if (environment.availability !== "ready")
    return (
      <Empty title={`${environment.label} is ${environment.availability}`}>
        Reports from this environment cannot be loaded. Select another environment or retry.
        <button className="inline-retry" onClick={reload}>
          Reload environments
        </button>
      </Empty>
    )
  return <ReportWorkspace {...{ environment, client, route, navigate, search, setSearch }} />
}
