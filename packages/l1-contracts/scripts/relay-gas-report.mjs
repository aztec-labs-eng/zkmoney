#!/usr/bin/env node
// Runs the relay gas tests, solidity/test/relay, and prints what they measure as Markdown: a row
// per relayed flow, the caps of solidity/test/relay/RelayGasLimits.sol, and a row per claim
// transaction. Rows follow the order of the tests in their files. Exits 1 when a test fails.
//
//   node scripts/relay-gas-report.mjs > relay-gas-report.md
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const SOL = join(PKG, "solidity")
const LIMITS = join(SOL, "test/relay/RelayGasLimits.sol")
// The report's order of the suites. A suite that is not listed follows them.
const FILES = [
  "DepositSweeps",
  "Registrations",
  "Passkeys",
  "Funding",
  "Withdrawals",
  "WithdrawalRoutes",
  "MigrationRefunds",
  "OldFactorySweeps",
  "Claims",
].map((name) => `test/relay/${name}.t.sol`)

// forge prints the results as one JSON line, after anything the build prints.
const run = spawnSync(
  join(SOL, "bootstrap.sh"),
  ["test", "--match-path", "test/relay/*", "--json", "-vv"],
  { encoding: "utf8", maxBuffer: 2 ** 30, stdio: ["ignore", "pipe", "inherit"] },
)
const json = (run.stdout ?? "").split("\n").findLast((line) => line.startsWith("{"))
if (json === undefined) {
  console.error(`forge printed no test results (exit ${run.status})`)
  process.exit(1)
}

/** Where a test is written: its file's place in the report, its file, and its place in the file. */
function place(file, contract, test) {
  const at = FILES.indexOf(file)
  const source = readFileSync(join(SOL, file), "utf8")
  const from = source.indexOf(`contract ${contract} `)
  return [at < 0 ? FILES.length : at, file, source.indexOf(`function ${test}(`, from)]
}

const tests = Object.entries(JSON.parse(json))
  .flatMap(([suite, { test_results: results }]) => {
    const [file, contract] = suite.split(":")
    return Object.entries(results).map(([signature, result]) => ({
      name: `${suite}:${signature}`,
      place: place(file, contract, signature.slice(0, signature.indexOf("("))),
      failed: result.status !== "Success",
      reason: result.reason,
      logs: result.decoded_logs ?? [],
    }))
  })
  .sort((a, b) => {
    const [rankA, fileA, offsetA] = a.place
    const [rankB, fileB, offsetB] = b.place
    return rankA - rankB || fileA.localeCompare(fileB) || offsetA - offsetB
  })

/** The fields of the log lines that start with `tag`, in test order. */
const lines = (tag) =>
  tests.flatMap((test) =>
    test.logs.filter((log) => log.startsWith(`${tag}|`)).map((log) => log.split("|").slice(1)),
  )

const gas = (value) => Number(value).toLocaleString("en-US")
const table = (head, rows) =>
  [head, head.map(() => "---"), ...rows].map((cells) => `| ${cells.join(" | ")} |`).join("\n")

// The relay's paid gas of a flow, by the flow's name, variant and order.
const paidGas = new Map(lines("PAID").map((fields) => [fields.slice(0, 3).join("|"), fields[3]]))
const flows = lines("FLOW").map(
  ([
    flow,
    variant,
    order,
    callGas,
    minGasLimit,
    limit,
    argsLen,
    fields,
    executeTxGas,
    claimGas,
  ]) => [
    flow,
    variant,
    order,
    gas(callGas),
    gas(minGasLimit),
    gas(limit),
    gas(argsLen),
    fields,
    gas(executeTxGas),
    gas(paidGas.get([flow, variant, order].join("|"))),
    gas(claimGas),
  ],
)

const constants = [
  ...readFileSync(LIMITS, "utf8").matchAll(/uint64 internal constant (\w+) = ([\d_]+);/g),
].map(([, name, value]) => [name, Number(value.replace(/_/g, ""))])
// A cap covers the limits named after its target: the cap's name without `_CAP`, or longer.
const caps = constants
  .filter(([name]) => name.endsWith("_CAP"))
  .map(([name, cap]) => {
    const target = name.slice(0, -"_CAP".length)
    const [largest, limit] = constants
      .filter(([other]) => other === target || (other.startsWith(`${target}_`) && other !== name))
      .reduce((most, next) => (next[1] > most[1] ? next : most))
    return [name, gas(cap), largest, gas(limit), (cap / limit).toFixed(2)]
  })

const claims = lines("CLAIM").map(([variant, path, count, each, assumed]) => [
  variant,
  path,
  count,
  gas(each),
  gas(assumed),
  Number(each) > Number(assumed) ? `over by ${gas(each - assumed)}` : "within",
])

const notes = lines("NOTE").map(([text, value]) => `- ${text}: ${gas(value)}`)
// A limit that holds its bounds but is off 1.2 times its minimum, rounded up to 5,000.
const unpinned = lines("LIMIT").map(
  ([flow, variant, order, minGasLimit, pin]) =>
    `- ${flow}, ${variant}, ${order}: the minimum is ${gas(
      minGasLimit,
    )}, so the limit to pin is ${gas(pin)}`,
)
const failures = tests.filter((test) => test.failed)

const FLOWS_INTRO = [
  "The gas of each wallet flow through aztec-relay's contracts, as `solidity/test/relay` measures",
  "it. `minGasLimit` is the smallest request gas limit the relay succeeds with, and `limit` is the",
  "constant the wallet sets. `paidGas` is what the relay pays the relayer for, which covers",
  "`executeTxGas`, the gas of the execute transaction. `claimGas` is the gas of a transaction that",
  "claims the one request.",
].join(" ")
const CLAIMS_INTRO = [
  "The gas of a claim transaction for each request it claims, against the gas the wallet's tips",
  "assume.",
].join(" ")

console.log(
  [
    "# Relay gas",
    FLOWS_INTRO,
    table(
      [
        "Flow",
        "Variant",
        "Sweep",
        "callGas",
        "minGasLimit",
        "limit",
        "argsLen",
        "ledger fields",
        "executeTxGas",
        "paidGas",
        "claimGas",
      ],
      flows,
    ),
    "## Caps",
    "The limit the wallet sets on a call that no flow here measures, per relay target.",
    table(["Cap", "Gas", "Largest limit", "Its gas", "Cap over limit"], caps),
    "## Claims",
    CLAIMS_INTRO,
    table(
      ["Claim transaction", "Outbox path", "Claims", "Gas a claim", "Assumed", "Result"],
      claims,
    ),
    ...(notes.length > 0 ? ["## Notes", notes.join("\n")] : []),
    ...(unpinned.length > 0 ? ["## Limits off their pin", unpinned.join("\n")] : []),
    ...(failures.length > 0
      ? ["## Failures", failures.map((test) => `- ${test.name}: ${test.reason}`).join("\n")]
      : []),
  ].join("\n\n"),
)

process.exit(failures.length > 0 || run.status !== 0 ? 1 : 0)
