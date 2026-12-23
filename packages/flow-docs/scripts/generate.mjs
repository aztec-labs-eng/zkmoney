// Turns flows/*.mjs into the site: an animated player, an edge case map and a page per flow.
// It fails when a flow names a test title, code path, symbol or screen that does not exist, so a
// renamed test breaks the build instead of leaving a dead link.
// Usage: node scripts/generate.mjs [--check]. `--check` stops after those checks.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const site = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const repo = resolve(site, "../..")
const docs = join(site, "docs")
const BLOB = "https://github.com/aztec-labs-eng/obsidion-wallet/blob/main"
const E2E = "packages/web-wallet/e2e"

const GROUPS = ["Accounts", "Funds in", "Payments", "Funds out", "Balances", "Upgrades"]
const KINDS = {
  ui: { label: "UI E2E", about: "Playwright drives the real wallet. CI runs it." },
  qa: { label: "UI E2E, manual", about: "Playwright drives the real wallet. CI does not run it." },
  skipped: { label: "UI E2E, disabled", about: "The Playwright test exists but is marked fixme." },
  protocol: { label: "Protocol E2E", about: "Real contracts and services, with no wallet UI." },
  unit: { label: "Unit or component", about: "Faked chain or services." },
}

/** Whether a script can run a flow through the code the UI calls. */
const INTERFACES = {
  ready: { label: "Ready", about: "A script can call the flow's shared code." },
  close: {
    label: "Close",
    about: "The shared code runs the flow, but some of its steps or checks are only in the UI.",
  },
  no: { label: "Not yet", about: "The UI runs the flow itself." },
}

/** What to do about a flow's test without the UI, from the questions on the Headless tests page. */
const VERDICTS = {
  done: { label: "Written", kind: "ui" },
  add: { label: "Add", kind: "qa" },
  repair: { label: "Repair", kind: "other" },
  skip: { label: "Not worth it", kind: "none" },
}

const flows = []
for (const f of readdirSync(join(site, "flows"))) {
  const flow = (await import(join(site, "flows", f))).default
  if (flow.key !== f.slice(0, -4)) throw new Error(`flows/${f}: key must be "${f.slice(0, -4)}"`)
  flows.push(flow)
}
flows.sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || a.order - b.order)

// ---- Checks -------------------------------------------------------------------------------------

const errors = []
const cache = new Map()
const source = (path) => {
  if (!cache.has(path)) {
    const file = join(repo, path)
    cache.set(path, existsSync(file) ? readFileSync(file, "utf8") : undefined)
  }
  return cache.get(path)
}
const lineAt = (text, index) => text.slice(0, index).split("\n").length

/** `test("title"`, `it.each([...])("title"` and variants, the title as the source spells it. */
const TEST =
  /(?:\b(?:test|it)(?:\.\w+)*|\](?:\s*as const)?\s*\))\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g

const testsIn = (path) =>
  [...(source(path) ?? "").matchAll(TEST)].map((m, i, all) => ({
    title: m[2],
    line: lineAt(source(path), m.index),
    body: source(path).slice(m.index, all[i + 1]?.index),
  }))

function kindOf(path, body) {
  if (path.startsWith(`${E2E}/`)) {
    if (/\btest\.fixme\(/.test(body)) return "skipped"
    return path.endsWith(".qa.ts") ? "qa" : "ui"
  }
  if (/\/e2e\/|^packages\/app-e2e\/|\.sandbox\.test\.ts$/.test(path)) return "protocol"
  return "unit"
}

/** Resolves a flow's test to its line and kind. `row` names one case of an `it.each` table. */
function resolveTest(where, t) {
  if (t.row) {
    const at = (source(t.file) ?? "").indexOf(JSON.stringify(t.row))
    if (at < 0) errors.push(`${where}: no case "${t.row}" in ${t.file}`)
    const line = at < 0 ? 1 : lineAt(source(t.file), at)
    return { ...t, title: t.row, kind: kindOf(t.file, ""), url: `${BLOB}/${t.file}#L${line}` }
  }
  const hit = testsIn(t.file).find((x) => x.title === t.title)
  if (!hit) {
    errors.push(`${where}: no test titled "${t.title}" in ${t.file}`)
    return { ...t, kind: "unit", url: "" }
  }
  return { ...t, kind: kindOf(t.file, hit.body), url: `${BLOB}/${t.file}#L${hit.line}` }
}

/**
 * The index where `name` is declared: by keyword or session `task`, else as a field or method. Typed
 * parameters, or a type or body after `()`, tell a method from a call.
 */
function declaredAt(text, name) {
  const keyword = "function|const|let|class|type|interface|enum|fn|global|struct"
  const method = String.raw`\(\s*(?:\w+\??\s*:|\)\s*[:{])`
  const hit =
    text.match(new RegExp(`\\b(?:${keyword})\\s+${name}\\b|\\btask\\("${name}"`)) ??
    text.match(
      new RegExp(
        `^\\s*(?:(?:public|static|async|readonly)\\s+)*${name}(?:\\??\\s*[:=]|${method})`,
        "m",
      ),
    )
  return hit ? hit.index + hit[0].indexOf(name) : -1
}

/** "path" or "path#symbol" to a link at the symbol's declaration. */
function codeLink(where, ref) {
  const [path, symbol] = ref.split("#")
  const text = source(path)
  if (text === undefined) return errors.push(`${where}: no file ${path}`), ""
  const at = symbol ? declaredAt(text, symbol) : -1
  if (symbol && at < 0) errors.push(`${where}: ${path} does not declare ${symbol}`)
  const name = symbol ?? path.split("/").pop()
  return `[\`${name}\`](${BLOB}/${path}${at < 0 ? "" : `#L${lineAt(text, at)}`})`
}

const screenFile = (f, name) => `screens/${f.key}-${name}.jpg`

for (const f of flows) {
  const at = (s) => `flows/${f.key}.mjs ${s}`
  if (!GROUPS.includes(f.group)) errors.push(at(`group "${f.group}" is not one of ${GROUPS}`))
  const actors = new Set(f.actors.map(([id]) => id))
  f.tests = Object.fromEntries(
    Object.entries(f.tests).map(([id, t]) => [id, resolveTest(at(`test ${id}`), t)]),
  )
  f.steps.forEach((s, i) => {
    s.links = (s.code ?? []).map((c) => codeLink(at(`step ${i + 1}`), c))
    for (const id of [s.from, s.to])
      if (!actors.has(id)) errors.push(at(`step ${i + 1}: no actor "${id}"`))
    if (s.screen && !(f.screens[s.screen] && existsSync(join(site, screenFile(f, s.screen)))))
      errors.push(at(`step ${i + 1}: no screen "${s.screen}"`))
  })
  for (const c of f.cases) {
    c.links = (c.code ?? []).map((x) => codeLink(at(`case ${c.id}`), x))
    if (!(c.at >= 1 && c.at <= f.steps.length)) errors.push(at(`case ${c.id}: no step ${c.at}`))
    c.covered = (c.tests ?? []).map((id) => {
      if (!f.tests[id]) errors.push(at(`case ${c.id}: no test "${id}"`))
      return { id, ...f.tests[id] }
    })
    if (!c.covered.length === !c.noTest)
      errors.push(at(`case ${c.id}: needs either \`tests\` or a \`noTest\` reason`))
  }
  const h = f.headless
  if (!INTERFACES[h.interface]) errors.push(at(`headless: no interface "${h.interface}"`))
  if (!VERDICTS[h.verdict] || !h.why) errors.push(at("headless: needs a verdict and a why"))
  if (!h.next === ["add", "repair"].includes(h.verdict))
    errors.push(at("headless: `next` goes with `add` and `repair` alone"))
  h.links = h.calls.map((c) => codeLink(at("headless"), c))
  if (h.closest) h.closest = resolveTest(at("headless"), h.closest)
  f.docs = (f.docs ?? []).map((d) => codeLink(at("docs"), d))
}
const headlessLinks = Object.fromEntries(
  Object.entries({
    platform: "packages/front-core/src/engine/page/page.ts#WalletPlatform",
    webSession: "packages/web-wallet/src/app/sessionDeps.ts",
    passkey: "packages/web-wallet/src/platform/auth/WebAlphaAuthService.ts#WebAlphaAuthService",
    world: "packages/tooling/sandbox-env/scripts/e2e-world/world.ts",
  }).map(([id, ref]) => [id, codeLink("generate.mjs headless", ref)]),
)
if (errors.length) {
  console.error(errors.join("\n"))
  process.exit(1)
}
console.log(`${flows.length} flows: every test, code and screen reference resolves`)
if (process.argv.includes("--check")) process.exit(0)

// ---- Diagrams -----------------------------------------------------------------------------------

const { renderSvg } = await import("@dbanks12/scrawlies/node")
const out = join(docs, "public/diagrams")
mkdirSync(out, { recursive: true })

const q = (s) => `"${s.replaceAll("\\", "\\\\").replaceAll('"', "'")}"`
const wrap = (s, width) => {
  const lines = [""]
  for (const word of s.split(" ")) {
    if (lines.at(-1) && lines.at(-1).length + word.length + 1 > width) lines.push("")
    lines[lines.length - 1] += (lines.at(-1) ? " " : "") + word
  }
  return lines
}
const STEP_SECONDS = 2.6

/** The happy path: a sequence diagram beside the wallet screen each step shows. */
function playerSource(f) {
  const color = Object.fromEntries(f.actors.map(([id, , c]) => [id, c]))
  const L = [`title ${q(f.title)}`, `desc ${q(f.summary)}`, "reveal ghost", ""]
  L.push("sequence flow autonumber at 0,0")
  for (const [id, label, c] of f.actors) L.push(`  box ${id} ${q(label)} .${c}`)
  f.steps.forEach((s, i) =>
    L.push(`  m${i}: ${s.from} ${s.dash ? "-->" : "->"} ${s.to} ${q(s.label)} .${color[s.from]}`),
  )
  const shown = []
  let current
  for (const s of f.steps) {
    if (s.screen) current = s.screen
    shown.push(current)
  }
  const id = (name) => `s_${name.replaceAll("-", "_")}`
  if (current) {
    L.push("", 'zone phone "Wallet" right-of flow 4')
    for (const name of new Set(shown.filter(Boolean)))
      L.push(
        `  image ${id(name)} ${q(`Wallet screen: ${name}`)} src="${screenFile(
          f,
          name,
        )}" at 0,0 size 16x35`,
      )
  }
  f.steps.forEach((s, i) => {
    L.push("", `step ${STEP_SECONDS}s`, `  show m${i}`)
    if (shown[i]) L.push(`  show ${id(shown[i])}`)
    if (shown[i - 1] && shown[i - 1] !== shown[i]) L.push(`  hide ${id(shown[i - 1])}`)
    const self = s.from === s.to
    L.push(`  focus ${self ? s.from : `${s.from} ${s.to}`}`, `  ${self ? "flash" : "token"} m${i}`)
    L.push(`  say ${q(s.say)}`)
  })
  return L.join("\n") + "\n"
}

/** An outdated test cannot pass as written, so it covers nothing. */
const coverage = (c) => {
  const kinds = c.covered.filter((t) => !t.outdated).map((t) => t.kind)
  if (kinds.includes("ui")) return "ui"
  return kinds.some((k) => k !== "skipped") ? "other" : "none"
}

/** The happy path as a spine, with each edge case beside the step it leaves from. */
function mapSource(f) {
  const L = [
    `title ${q(`${f.title}: edge cases`)}`,
    `desc ${q(`Where ${f.title} can leave its happy path.`)}`,
    "",
  ]
  L.push("style ui .green", "style other .yellow", "style none .gray dash=dashed", "")
  let y = 0
  f.steps.forEach((s, i) => {
    const label = wrap(`${i + 1}. ${s.label}`, 30)
    const cases = f.cases.filter((c) => c.at === i + 1)
    const top = y
    for (const c of cases) {
      const text = [...wrap(`${c.when}:`, 58), ...wrap(c.then, 58)]
      const h = 1 + text.length * 1.3
      L.push(
        `box c_${c.id} ${q(text.join("\n"))
          .replaceAll("\\\\n", "\\n")
          .replaceAll("\n", "\\n")} .${coverage(c)} at 27,${y.toFixed(1)} size 34x${h.toFixed(1)}`,
      )
      y += h + 1
    }
    const h = 1 + label.length * 1.3
    L.push(
      `box s${i} ${q(label.join("\n")).replaceAll("\n", "\\n")} .blue at 0,${top.toFixed(
        1,
      )} size 19x${h.toFixed(1)}`,
    )
    y = Math.max(y, top + h + 1.4)
    for (const c of cases) L.push(`s${i}.right -> c_${c.id}.left dash=dashed`)
    if (i) L.push(`s${i - 1}.bottom -> s${i}.top`)
  })
  return L.join("\n") + "\n"
}

const sizes = {}
function draw(name, src, player) {
  const { svg, diags } = renderSvg(src, { baseDir: site, assetRoot: site, player, static: !player })
  const bad = diags.filter((d) => d.severity === "error")
  if (bad.length) throw new Error(`${name}: ${JSON.stringify(bad)}\n${src}`)
  const [, w, h] = svg.match(/^<svg[^>]* width="([\d.]+)" height="([\d.]+)"/)
  sizes[name] = [+w, +h]
  // Diagram.vue sets `dark` on a player and inverts its frame; this turns the screenshots back.
  const css = "<style>.dark use{filter:invert(1) hue-rotate(180deg)}</style>"
  writeFileSync(join(out, `${name}.svg`), svg.replace(/<\/svg>\s*$/, `${css}</svg>`))
}

// ---- Pages --------------------------------------------------------------------------------------

const cell = (s) => s.replaceAll("|", "\\|").replaceAll("\n", " ").replaceAll("<", "&lt;")
const badge = (kind) => `<span class="kind ${kind}">${KINDS[kind].label}</span>`
const testLink = (t) => `[${cell(t.title)}](${t.url})`
const readiness = (h) =>
  `<span class="kind ${{ ready: "ui", close: "other", no: "none" }[h.interface]}">${
    INTERFACES[h.interface].label
  }</span>`
const verdictBadge = (v) => `<span class="kind ${VERDICTS[v].kind}">${VERDICTS[v].label}</span>`
/** The layer a headless chain test drives, which its package tells. */
const layerOf = ({ file }) =>
  file.startsWith("packages/app-e2e/")
    ? "contracts and services"
    : file.startsWith("packages/sdk/")
    ? "SDK"
    : "wallet engine"
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`

function page(f) {
  const tests = Object.values(f.tests)
  const byUi = f.cases.filter((c) => coverage(c) === "ui").length
  return `---
title: ${JSON.stringify(f.title)}
---

# ${f.title}

${f.summary}

- **Starts when:** ${f.starts}
- **Done when:** ${f.done}

## Step by step {#steps}

<Diagram name="${f.key}" player alt="${f.title}, step by step" />

| Step | What happens | Code |
| --- | --- | --- |
${f.steps
  .map((s, i) => `| ${i + 1}. ${cell(s.label)} | ${cell(s.say)} | ${s.links.join(", ")} |`)
  .join("\n")}

## Edge cases {#edge-cases}

A UI E2E test in CI covers ${byUi} of these ${plural(f.cases.length, "case")}.

<Diagram name="${f.key}-cases" alt="${f.title}: edge cases">
<span class="kind ui">UI E2E in CI</span> <span class="kind other">Another test</span> <span class="kind none">No test linked</span>
</Diagram>

| At step | When | What happens | Tested by | Code |
| --- | --- | --- | --- | --- |
${f.cases
  .map(
    (c) =>
      `| ${c.at} | ${cell(c.when)} | ${cell(c.then)} | ${
        c.covered.map((t) => `${badge(t.kind)} ${testLink(t)}`).join("<br>") ||
        `<span class="kind none">None</span> ${cell(c.noTest)}`
      } | ${c.links.join(", ")} |`,
  )
  .join("\n")}

## Tests {#tests}

| Test | Kind | What it proves |
| --- | --- | --- |
${tests.map((t) => `| ${testLink(t)} | ${badge(t.kind)} | ${cell(t.proves)} |`).join("\n")}

## Headless test {#headless}

${verdictBadge(f.headless.verdict)} ${f.headless.why}${
    f.headless.next ? ` **Next:** ${f.headless.next}` : ""
  }

[Headless tests](/headless.html) compares every flow.

- **Interface:** ${readiness(f.headless)} ${
    INTERFACES[f.headless.interface].about
  } Start from ${f.headless.links.join(", ")}.
${(f.headless.inUi ?? [])
  .map((s) => `- **Still in the UI:** ${s}\n`)
  .join("")}- **Closest test:** ${
    f.headless.closest
      ? `${testLink(f.headless.closest)}, on the ${layerOf(f.headless.closest)}. ${
          f.headless.verdict === "done"
            ? "It covers the flow."
            : `**It leaves out:** ${f.headless.closest.misses}`
        }`
      : "None."
  }
${
  f.docs.length ? `\n## Further reading {#docs}\n\n${f.docs.map((d) => `- ${d}`).join("\n")}\n` : ""
}`
}

function index() {
  const row = (f) => {
    const ui = Object.values(f.tests).filter((t) => t.kind === "ui").length
    const covered = f.cases.filter((c) => coverage(c) === "ui").length
    return `| [${f.title}](/flows/${f.key}.html) | ${cell(f.summary)} | ${
      ui || '<span class="kind none">None</span>'
    } | ${covered} of ${f.cases.length} |`
  }
  return `---
title: zk.money flows
---

# zk.money flows

Each page follows one flow through the wallet, the services and the contracts. It shows the happy path, the edge cases, and the tests that cover them.

${GROUPS.filter((g) => flows.some((f) => f.group === g))
  .map(
    (g) => `## ${g}

| Flow | What it does | UI E2E tests in CI | Edge cases they cover |
| --- | --- | --- | --- |
${flows
  .filter((f) => f.group === g)
  .map(row)
  .join("\n")}`,
  )
  .join("\n\n")}

## Kinds of test {#kinds}

${Object.entries(KINDS)
  .map(([k, v]) => `- ${badge(k)} ${v.about}`)
  .join("\n")}

[Test coverage](/coverage.html) lists every UI E2E test and the flows that link it. [Headless tests](/headless.html) says which tests are worth adding.
`
}

/** Which flows deserve a test without the UI, and why the others do not. */
function headlessPage() {
  const by = (v) => flows.filter((f) => f.headless.verdict === v)
  const link = (f) => `[${f.title}](/flows/${f.key}.html#headless)`
  const work = (v) => `| Flow | Why | What to do |
| --- | --- | --- |
${by(v)
  .map((f) => `| ${link(f)} | ${cell(f.headless.why)} | ${cell(f.headless.next)} |`)
  .join("\n")}`
  const noTest = flows.flatMap((f) => f.cases.filter((c) => c.noTest).map((c) => ({ f, c })))
  return `---
title: Headless tests
---

# Headless tests

A headless test runs a flow on a chain through the code the UI calls, with no browser. This page says which tests are worth the work. Add ${
    by("add").length
  }, repair ${by("repair").length}, and leave the other ${by("skip").length} flows as they are.

## Which tests are worth it {#bar}

A new test on a chain must get three yeses:

1. **Would a break cost people funds or their account?** A wrong message or a disabled button does not count.
2. **Does it need a real chain or service to show?** If not, a unit test is faster and fails less often.
3. **Would every current test miss it?** A second path through the same code finds nothing new.

## Tests to add {#add}

${work("add")}

## Tests to repair {#repair}

These tests exist, but the screens changed under them. A repair costs less than a new test.

${work("repair")}
${
  by("done").length
    ? `\n## Written {#done}\n\n${by("done")
        .map((f) => `- ${link(f)}`)
        .join("\n")}\n`
    : ""
}
## Not worth writing {#skip}

| Flow | Why not |
| --- | --- |
${by("skip")
  .map((f) => `| ${link(f)} | ${cell(f.headless.why)} |`)
  .join("\n")}

## Edge cases with no test {#no-test}

${plural(noTest.length, "edge case")} of ${flows.reduce((n, f) => n + f.cases.length, 0)} ${
    noTest.length === 1 ? "has" : "have"
  } no test, and none needs one.

| Flow | When | Why not |
| --- | --- | --- |
${noTest
  .map(
    ({ f, c }) =>
      `| [${f.title}](/flows/${f.key}.html#edge-cases) | ${cell(c.when)} | ${cell(c.noTest)} |`,
  )
  .join("\n")}

## Can a script run the flow? {#interfaces}

This is a separate question. The UI should call shared code, \`wallet-features\`, that a script can call too.

${Object.entries(INTERFACES)
  .map(
    ([k, v]) =>
      `- ${readiness({ interface: k })} ${plural(
        flows.filter((f) => f.headless.interface === k).length,
        "flow",
      )}. ${v.about}`,
  )
  .join("\n")}

| Flow | Interface | Only in the UI |
| --- | --- | --- |
${flows
  .map(
    (f) =>
      `| ${link(f)} | ${readiness(f.headless)} | ${(f.headless.inUi ?? [])
        .map(cell)
        .join("<br>")} |`,
  )
  .join("\n")}

No script can run the whole wallet yet. The engine takes its browser parts through ${
    headlessLinks.platform
  }, but only the web app supplies them all, in ${
    headlessLinks.webSession
  }. Sign-up, sign-in and backup passkeys also depend on ${
    headlessLinks.passkey
  }. The test world in ${
    headlessLinks.world
  } already runs the chain and the services. None of the tests above waits for this, because the browser tests can run them.
`
}

/** Every UI E2E test in the repo, so a new spec with no flow shows up here. */
function coveragePage() {
  const specs = readdirSync(join(repo, E2E), { recursive: true })
    .filter((p) => /\.(spec|qa)\.ts$/.test(p) && !p.startsWith("preflight/"))
    .sort()
  const rows = specs.flatMap((p) => {
    const file = `${E2E}/${p}`
    return testsIn(file)
      .filter((t) => !t.body.startsWith("test.describe"))
      .map((t) => {
        const linked = flows.filter((f) =>
          Object.values(f.tests).some((x) => x.file === file && x.title === t.title),
        )
        return `| [${cell(t.title)}](${BLOB}/${file}#L${t.line}) | ${badge(
          kindOf(file, t.body),
        )} | ${
          linked.map((f) => `[${f.title}](/flows/${f.key}.html)`).join(", ") ||
          '<span class="kind none">No flow</span>'
        } |`
      })
  })
  return `---
title: Test coverage
---

# Test coverage

Every UI E2E test in [\`${E2E}\`](${BLOB}/${E2E}), except the preflight checks of the harness itself.

| Test | Kind | Flows |
| --- | --- | --- |
${rows.join("\n")}
`
}

rmSync(join(docs, "flows"), { recursive: true, force: true })
mkdirSync(join(docs, "flows"), { recursive: true })
for (const f of flows) {
  draw(f.key, playerSource(f), true)
  draw(`${f.key}-cases`, mapSource(f), false)
  writeFileSync(join(docs, "flows", `${f.key}.md`), page(f))
}
writeFileSync(join(docs, "index.md"), index())
writeFileSync(join(docs, "coverage.md"), coveragePage())
writeFileSync(join(docs, "headless.md"), headlessPage())
const sidebar = [
  { text: "Overview", link: "/" },
  { text: "Test coverage", link: "/coverage.html" },
  { text: "Headless tests", link: "/headless.html" },
  ...GROUPS.map((g) => ({
    text: g,
    items: flows
      .filter((f) => f.group === g)
      .map((f) => ({ text: f.title, link: `/flows/${f.key}.html` })),
  })).filter((g) => g.items.length),
]
writeFileSync(join(docs, ".vitepress/generated.json"), JSON.stringify({ sidebar, sizes }, null, 2))
