import assert from "node:assert/strict"
import { createServer } from "node:http"
import { openCardRecoveryBrowser } from "./cardRecovery.browser.mjs"
import { withCardRecoveryCleanup } from "./cardRecovery.cleanup.ts"
// Run with Node24 and the pinned Playwright browser path. This starts no PXE or service admission.
if (!process.env.PLAYWRIGHT_BROWSERS_PATH)
  throw new Error("Set PLAYWRIGHT_BROWSERS_PATH to the pinned browser installation")
const received = []
const upstream = createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  received.push({
    method: req.method,
    path: req.url,
    authorization: req.headers.authorization,
    body: Buffer.concat(chunks).toString(),
  })
  res.writeHead(503, { "content-type": "application/json" })
  res.end('{"error":"test-only-withheld"}')
})
await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve))
let fixture
await withCardRecoveryCleanup(async () => {
  fixture = await openCardRecoveryBrowser({
    nodeUrl: "http://127.0.0.1:1",
    l1Url: "http://127.0.0.1:1",
    gatewayUrl: `http://127.0.0.1:${upstream.address().port}`,
  })
  assert.equal(await fixture.page.evaluate(() => crossOriginIsolated), true)
  assert.deepEqual(await fixture.checkMemoryStore(), { before: null, value: "sqlite-memory" })
  const results = await fixture.page.evaluate(async () => {
    const statuses = []
    for (const method of ["GET", "PUT"]) {
      const response = await fetch("/card/operations/probe?case=transport", {
        method,
        headers: {
          "authorization": "Bearer synthetic-transport-only",
          "content-type": "application/json",
        },
        ...(method === "PUT" ? { body: '{"exact":"bytes"}' } : {}),
      })
      statuses.push({ status: response.status, body: await response.text() })
    }
    return statuses
  })
  assert.deepEqual(results, [
    { status: 503, body: '{"error":"test-only-withheld"}' },
    { status: 503, body: '{"error":"test-only-withheld"}' },
  ])
  assert.deepEqual(received, [
    {
      method: "GET",
      path: "/card/operations/probe?case=transport",
      authorization: "Bearer synthetic-transport-only",
      body: "",
    },
    {
      method: "PUT",
      path: "/card/operations/probe?case=transport",
      authorization: "Bearer synthetic-transport-only",
      body: '{"exact":"bytes"}',
    },
  ])
  assert.deepEqual(await fixture.checkDurableStore("committed-before-restart"), {
    before: null,
    value: "committed-before-restart",
  })
  await fixture.restartBrowser()
  assert.deepEqual(await fixture.checkDurableStore(), {
    before: "committed-before-restart",
    value: "committed-before-restart",
  })
  console.log("PINNED_BROWSER_PROCESS_RESTART_OPFS_PASS")
  console.log(
    "PINNED_BROWSER_BRIDGE_BUNDLE_SQLITE_HTTP_TRANSPORT_PASS",
    fixture.page.context().browser().version(),
  )
  console.log("Transport-only fixture; no genuine gateway admission or monetary acceptance.")
}, [
  () => fixture?.close(),
  () =>
    new Promise((resolve, reject) =>
      upstream.close((error) => (error ? reject(error) : resolve())),
    ),
])
