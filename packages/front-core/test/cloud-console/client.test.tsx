import { act, renderHook, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import {
  CloudConsoleClient,
  cloudConsoleQueryKey,
  cloudConsoleRecordKey,
  useCloudConsoleResource,
} from "../../src/cloud-console/index.js"

const scope = { environment: "staging", sourceId: "error-reports" }
const controller = () => new AbortController()
const record = {
  ...scope,
  id: "9223372036854775807",
  title: "<script>inert</script>",
  message: "Unicode 🧪",
  timestamp: "2026-09-11T10:00:00.123456Z",
  context: null,
  platform: null,
  appVersion: null,
}
const page = {
  items: [record],
  asOf: record.timestamp,
  fetchedAt: record.timestamp,
  status: "complete",
}
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

describe("cloud-console client", () => {
  it("keeps search in POST bodies and uses the session CSRF token", async () => {
    const fetch = vi.fn().mockResolvedValue(response(page))
    const client = new CloudConsoleClient({ fetch, csrfToken: "csrf" })
    await client.list(scope, { search: "private %_🧪", limit: 50 }, controller().signal)
    expect(fetch.mock.calls[0][0]).toBe("/api/v1/environments/staging/sources/error-reports/search")
    expect(fetch.mock.calls[0][1]).toMatchObject({
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      headers: { "X-CSRF-Token": "csrf" },
      body: JSON.stringify({ search: "private %_🧪", limit: 50 }),
    })
  })
  it("preserves decimal IDs and UTC microseconds", async () => {
    const fetch = vi.fn().mockResolvedValue(response(record))
    const client = new CloudConsoleClient({ fetch })
    const result = await client.detail(scope, record.id, controller().signal)
    expect(result.id).toBe(record.id)
    expect(result.timestamp).toBe(record.timestamp)
    expect(fetch.mock.calls[0][0]).toContain(record.id)
  })
  it("rejects mismatched environment, source, report and cutoff responses", async () => {
    for (const bad of [
      { ...record, environment: "production" },
      { ...record, sourceId: "logs" },
    ]) {
      const client = new CloudConsoleClient({
        fetch: vi.fn().mockResolvedValue(response({ ...page, items: [bad] })),
      })
      await expect(client.list(scope, {}, controller().signal)).rejects.toMatchObject({
        code: "invalid_response",
      })
    }
    const client = new CloudConsoleClient({ fetch: vi.fn().mockResolvedValue(response(record)) })
    await expect(client.detail(scope, "1", controller().signal)).rejects.toMatchObject({
      code: "invalid_response",
    })
    const summary = new CloudConsoleClient({
      fetch: vi.fn().mockResolvedValue(response({ ...scope, asOf: "wrong" })),
    })
    await expect(
      summary.summary(scope, { asOf: record.timestamp }, controller().signal),
    ).rejects.toMatchObject({ code: "invalid_response" })
  })
  it("scopes query and record identities including cursors and avoids property order differences", () => {
    expect(cloudConsoleRecordKey(record)).not.toBe(
      cloudConsoleRecordKey({ ...record, environment: "production" }),
    )
    expect(cloudConsoleQueryKey(scope, "list", { search: "a", cursor: "b" })).toBe(
      cloudConsoleQueryKey(scope, "list", { cursor: "b", search: "a" }),
    )
    expect(cloudConsoleQueryKey(scope, "list", { cursor: "a" })).not.toBe(
      cloudConsoleQueryKey({ ...scope, sourceId: "logs" }, "list", { cursor: "a" }),
    )
  })
  it("reports session expiry and never forwards arbitrary server error text", async () => {
    const onSessionExpired = vi.fn()
    const client = new CloudConsoleClient({
      fetch: vi.fn().mockResolvedValue(response({ error: "raw private body" }, 401)),
      onSessionExpired,
    })
    await expect(client.environments(controller().signal)).rejects.toMatchObject({
      message: "unauthenticated",
    })
    expect(onSessionExpired).toHaveBeenCalledOnce()
    const other = new CloudConsoleClient({
      fetch: vi.fn().mockResolvedValue(response({ error: "raw private body" }, 500)),
    })
    await expect(other.environments(controller().signal)).rejects.toMatchObject({
      message: "internal_error",
    })
  })
})

it("aborts requests and discards late completions even when transport ignores abort", async () => {
  const pending: { signal: AbortSignal; resolve: (value: string) => void }[] = []
  const load = (signal: AbortSignal) =>
    new Promise<string>((resolve) => pending.push({ signal, resolve }))
  const { result, rerender, unmount } = renderHook(
    ({ key }) => useCloudConsoleResource(key, load),
    { initialProps: { key: "staging:reports:1" } },
  )
  rerender({ key: "production:reports:1" })
  expect(pending[0].signal.aborted).toBe(true)
  await act(() => pending[1].resolve("Production report"))
  await waitFor(() =>
    expect(result.current).toMatchObject({ status: "ready", data: "Production report" }),
  )
  await act(() => pending[0].resolve("Stale staging report"))
  expect(result.current).toMatchObject({ status: "ready", data: "Production report" })
  unmount()
  expect(pending[1].signal.aborted).toBe(true)
})

it("captures environment and cutoff before a request can mutate its input", async () => {
  let complete!: (response: Response) => void
  const client = new CloudConsoleClient({
    fetch: vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          complete = resolve
        }),
    ),
  })
  const mutableScope = { ...scope }
  const query = { asOf: record.timestamp }
  const pending = client.list(mutableScope, query, controller().signal)
  mutableScope.environment = "production"
  query.asOf = "different-cutoff"
  complete(response(page))
  await expect(pending).resolves.toEqual(page)
})

it("does not expire the current session after an aborted old request returns 401", async () => {
  let complete!: (response: Response) => void
  const onSessionExpired = vi.fn()
  const client = new CloudConsoleClient({
    fetch: vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          complete = resolve
        }),
    ),
    onSessionExpired,
  })
  const abort = controller()
  const pending = client.environments(abort.signal)
  abort.abort()
  complete(response({ error: "unauthenticated" }, 401))
  await expect(pending).rejects.toMatchObject({ code: "unauthenticated" })
  expect(onSessionExpired).not.toHaveBeenCalled()
})
