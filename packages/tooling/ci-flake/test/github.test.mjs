// applyTriage against a local stand-in for the GitHub REST API that keeps issue state.
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { after, before, beforeEach, test } from "node:test"
import { githubClient } from "../src/github.mjs"
import { applyTriage, testKey } from "../src/triage.mjs"

let server
let github
let state

function handle(method, path, body) {
  const issueMatch = /^\/repos\/o\/r\/issues\/(\d+)(\/\w+)?$/.exec(path)
  const issue = issueMatch && state.issues.find((i) => i.number === Number(issueMatch[1]))
  if (method === "GET" && path === "/repos/o/r/issues")
    return [200, state.issues.filter((i) => i.state === "open")]
  if (method === "POST" && path === "/repos/o/r/issues") {
    if (body.assignees?.includes("outsider")) return [422, { message: "Validation Failed" }]
    const created = {
      number: state.next++,
      state: "open",
      body: body.body,
      labels: body.labels.map((name) => ({ name })),
      assignees: body.assignees,
      comments: [],
    }
    state.issues.push(created)
    return [201, created]
  }
  if (issue && method === "GET" && issueMatch[2] === "/comments") return [200, issue.comments]
  if (issue && method === "POST" && issueMatch[2] === "/comments") {
    issue.comments.push({ body: body.body })
    return [201, {}]
  }
  if (issue && method === "POST" && issueMatch[2] === "/labels") {
    issue.labels.push(...body.labels.map((name) => ({ name })))
    return [200, issue.labels]
  }
  if (issue && method === "PATCH") {
    issue.state = body.state
    return [200, issue]
  }
  if (method === "POST" && path.endsWith("/dispatches")) {
    if (state.failDispatch) return [500, { message: "unavailable" }]
    state.dispatches.push(body)
    return [204]
  }
  return [404, { message: `${method} ${path}` }]
}

before(async () => {
  server = createServer(async (request, response) => {
    let raw = ""
    for await (const chunk of request) raw += chunk
    const url = new URL(request.url, "http://x")
    const page = Number(url.searchParams.get("page") ?? 1)
    const [status, json] =
      request.method === "GET" && page > 1
        ? [200, []]
        : handle(request.method, url.pathname, raw && JSON.parse(raw))
    response.writeHead(status, { "content-type": "application/json" })
    response.end(json === undefined ? "" : JSON.stringify(json))
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  github = githubClient({
    repository: "o/r",
    token: "t",
    api: `http://127.0.0.1:${server.address().port}`,
  })
})
after(() => server.close())
beforeEach(() => {
  state = { issues: [], next: 50, dispatches: [], failDispatch: false }
})

const flaked = (id, owners) => ({
  id,
  suite: "sdk-1",
  file: null,
  name: id,
  disposition: "flaked",
  pattern: { regex: id, github: owners },
  attempts: [{ attempt: 1, status: "failed", excerpt: "x", log: "l" }],
})
const reports = (...tests) => [
  {
    run: { runId: 1, runAttempt: 1, url: "u", sha: "s", ref: "r" },
    artifact: "a",
    units: [],
    tests,
  },
]
const existing = (number, id) => ({
  number,
  state: "open",
  body: `<!-- ci-flake-test: ${testKey(id)} -->`,
  labels: [{ name: "flaky-test" }, { name: "deflake-wanted" }, { name: "deflake-requested" }],
  comments: [],
})
const triage = (input) =>
  applyTriage({ reports: input, attempt: 1, github, codeowners: [], deflakeRef: "next" })

test("triage comments on an open issue, opens a new one and requests a deflake for it", async () => {
  state.issues.push(existing(9, "known"))
  await triage(reports(flaked("known", ["dbanks12"]), flaked("new", ["outsider"])))
  const [known, created] = state.issues
  assert.match(known.comments[0].body, /^<!-- ci-flake-occurrence: 1\/1\/\w+ -->\n@dbanks12: /)
  // GitHub refused the outsider as an assignee, so the issue was opened without assignees.
  assert.equal(created.assignees, undefined)
  assert.match(created.comments[0].body, /@outsider: /)
  assert.deepEqual(state.dispatches, [{ ref: "next", inputs: { issues: "50" } }])
  assert.ok(created.labels.some((label) => label.name === "deflake-requested"))
})

test("a repeated triage posts no comment twice and requests no deflake twice", async () => {
  const input = reports(flaked("new", ["dbanks12"]))
  await triage(input)
  await triage(input)
  assert.equal(state.issues.length, 1)
  assert.equal(state.issues[0].comments.length, 1)
  assert.equal(state.dispatches.length, 1)
})

test("a failed deflake request is retried by the next triage", async () => {
  state.failDispatch = true
  await assert.rejects(triage(reports(flaked("new", ["dbanks12"]))), /dispatches: 500/)
  state.failDispatch = false
  await triage(reports())
  assert.deepEqual(state.dispatches, [{ ref: "next", inputs: { issues: "50" } }])
})

test("triage closes all but the lowest-numbered open issue of a test", async () => {
  state.issues.push(existing(12, "dup"), existing(11, "dup"))
  await triage(reports())
  assert.deepEqual(
    state.issues.map((issue) => [issue.number, issue.state]),
    [
      [12, "closed"],
      [11, "open"],
    ],
  )
  assert.equal(state.issues[0].comments[0].body, "Duplicate of #11.")
})
