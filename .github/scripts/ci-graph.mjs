/**
 * What CI runs, as data.
 *
 * The vocabulary:
 *   unit   — a named bucket of file paths. Every file in the repo is in exactly one.
 *   dep    — "a change in A can break B". Units point at the units they consume.
 *   job    — one thing CI spends money on, and the units it actually builds and tests.
 *   blast  — a unit so central it books jobs directly, without a dep chain (the lockfile).
 *   alias  — an old flag name, kept so ci.yml's existing conditions still work.
 *
 * To decide whether a job runs: start from the units it needs, follow deps as far as they go,
 * and check whether anything that changed is in the set you end up with.
 *
 * Nothing here computes — the resolver walks these tables and emits a decision record saying
 * what runs and why. `ci-graph.generated.mjs` holds the units and deps read straight out of the
 * two pnpm workspaces and out of what each workflow invokes. Never edit that file.
 *
 * How to change CI:
 *   1. New package         — nothing to do. It is generated.
 *   2. New job             — one JOBS entry, listing what it builds.
 *   3. Job runs too often  — take a unit off its needs, or split the unit finer.
 *   4. Job missed a change — add the missing dep, and say why in one line.
 *   5. New non-code input  — one DECLARED_UNITS entry so no path is left unowned.
 */

// ── Units the workspace graph cannot see ────────────────────────────────────────────────────
//
// `paths` says which files the unit owns, and defaults to the unit id. A trailing `/` is a
// directory prefix, `*.ext` a suffix, anything else an exact path. Precedence is exact >
// suffix > longest prefix: "it is a markdown file" outranks "it is in this directory", which
// keeps a package's own docs out of its suite.
//
// `partOf` carves a few files out of a package into their own unit, so a job can depend on
// just that part. The package keeps a dep on what was carved out, so anything depending on the
// whole package still sees the change.

export const DECLARED_UNITS = {
  // The @aztec pins the VK rebuild and the sandbox boot both read. Split out because the drift
  // guards depend on the pin without depending on the packages that carry it.
  "aztec-version-pin": {
    paths: [
      "packages/core/package.json",
      "packages/contracts/package.json",
      "packages/sdk/package.json",
      "packages/backend/package.json",
    ],
    partOf: ["packages/core", "packages/contracts", "packages/sdk", "packages/backend"],
  },

  // Contract sources are split to the granularity the drift guards key on: a paylink edit must
  // not pay for the 30-minute nargo+bb VK rebuild, and vice versa.
  "packages/contracts/contracts/paylink": { partOf: "packages/contracts" },
  "packages/contracts/contracts/libs/paylink_note": { partOf: "packages/contracts" },
  "packages/contracts/contracts/libs/app_attest_chain": { partOf: "packages/contracts" },
  "packages/contracts/contracts/alpha/alpha_account": { partOf: "packages/contracts" },
  "packages/contracts/circuits/app_attest_chain": { partOf: "packages/contracts" },
  "packages/contracts/circuits/zkJWT": { partOf: "packages/contracts" },
  "packages/contracts/test": { partOf: "packages/contracts" },

  "packages/core/src/constants": { partOf: "packages/core" },
  "packages/sdk/scripts/app-attest": { partOf: "packages/sdk" },

  // The checked-in deploy record the paylink guard diffs against.
  "backend/deployed-contracts": {
    paths: ["packages/backend/address-registry/deployed-contracts.json"],
    partOf: "packages/backend/address-registry",
  },

  // The paylink freshness check and what it reads. Split out so the guard is not booked by
  // every unrelated Express change.
  "backend/paylink-freshness": {
    paths: [
      "packages/backend/src/deploy.ts",
      "packages/backend/src/checkPaylinkFreshness.test.ts",
      "packages/backend/scripts/check-paylink-freshness.ts",
    ],
    partOf: "packages/backend",
  },

  // ── Non-package inputs ────────────────────────────────────────────────────────────────
  "repo/manifests": { paths: ["package.json", "tsconfig.json", "pnpm-workspace.yaml"] },
  "repo/lockfile": { paths: ["pnpm-lock.yaml"] },
  "repo/patches": { paths: ["patches/"] },

  // The nested workspace root. Its pnpm.overrides map decides which sources the mobile vitest
  // suite resolves, so it reaches every mobile job and nothing else.
  "mobile/workspace": {
    paths: [
      "packages/mobile/package.json",
      "packages/mobile/pnpm-lock.yaml",
      "packages/mobile/pnpm-workspace.yaml",
      "packages/mobile/patches/",
      "packages/mobile/scripts/",
      "packages/mobile/aztec/",
      "packages/mobile/noir/",
      "packages/mobile/obsidion/",
    ],
  },

  // The frozen v4 generation: real sources, no workspace membership. Reached only through
  // sdk-mobile-v4, which links the snapshot.
  "mobile/generations-v4": {
    paths: [
      "packages/mobile/generations/",
      "packages/mobile/aztec/foundation-v4/",
      "packages/mobile/obsidion/prover-mobile-v4/",
    ],
  },

  "scripts/build": {
    paths: [
      "scripts/build_contracts.sh",
      "scripts/codegen.sh",
      "scripts/transform-artifact.js",
      "scripts/update_versions.sh",
      "scripts/build-oxide-tee.mjs",
    ],
  },
  "scripts/dev-env": { paths: ["scripts/dev-env/"] },
  "scripts/core-isolation": { paths: ["scripts/verify-core-isolation.mjs"] },
  "scripts/other": { paths: ["scripts/"] },

  "vendor/oxide/noir-projects": { paths: ["vendor/oxide/noir-projects/"] },
  "vendor/oxide/other": { paths: ["vendor/oxide/"] },
  // A submodule bump appears in the diff as the bare gitlink, and can have moved anything
  // inside it — so it reaches the vendored packages and the Noir sources alike.
  "vendor/oxide@pointer": { paths: ["vendor/oxide"] },

  "iac": { paths: ["iac/"] },

  // Every .md anywhere plus the vault, including its .obsidian config and stray .txt. ci.yml
  // cannot use paths-ignore instead: a filtered-out workflow never reports `ci / gate`, and
  // branch protection strands the required check at "Expected" forever.
  "docs": { paths: ["docs/", "*.md", "*.mdx"] },

  "repo/tooling": {
    paths: [
      ".prettierrc",
      ".prettierignore",
      ".dockerignore",
      ".gitmodules",
      ".gitignore",
      ".vscode/",
      ".claude/",
      "AGENTS.md",
    ],
  },
  "repo/attic": { paths: ["scorecards/", ".design-sync/", "migration-walkthrough.html"] },

  // Anything under .github that is not a workflow, action or script. It books nothing on its
  // own — ci/checks already fires on any .github path — but every path needs an owner.
  ".github/other": { paths: [".github/"] },
}

// ── Edges the manifests do not carry ────────────────────────────────────────────────────────
//
// Every entry is a channel that is real at runtime but invisible to `dependencies`. Nothing
// else belongs here — if a dep is declared in a package.json, the generated graph already
// has it.

export const EXTRA_DEPS = [
  {
    unit: "packages/contracts",
    deps: ["vendor/oxide/noir-projects", "scripts/build"],
    why: "build_contracts.sh compiles Noir out of the submodule; the class-id suites pin ids of contracts compiled from it.",
  },
  {
    unit: "packages/mobile/obsidion/sdk-mobile-v4",
    deps: ["mobile/generations-v4"],
    why: "Links the frozen v4 snapshot, which is not a workspace package.",
  },
  {
    unit: "packages/backend",
    deps: ["scripts/build"],
    why: "build-oxide-tee.mjs produces the vendored @oxide/* dest/ the backend imports.",
  },
  {
    unit: "vendor/oxide/yarn-project/oxide-lib",
    deps: ["vendor/oxide/other"],
    why: "The nitro-validator out/ and the parent l1-contracts forge build must exist before gen_abis.mjs emits the ABIs every oxide package builds against.",
  },
  {
    unit: "vendor/oxide/other",
    deps: ["vendor/oxide@pointer"],
  },
  {
    unit: "vendor/oxide/noir-projects",
    deps: ["vendor/oxide@pointer"],
  },
]

// ── Fail-open, as data rather than an `||` chain ────────────────────────────────────────────
//
// `jobs: "*"` means every job. The mobile exclusions are the macos-15 minutes: the scarcest
// resource in the repo, so only a lockfile earns a parity run.

export const BLAST = {
  "repo/lockfile": { jobs: "*", why: "Any resolution change can move any suite's inputs." },
  "repo/manifests": { jobs: "*", except: ["bbrn/parity"] },
  "repo/patches": { jobs: "*", except: ["bbrn/parity"] },
  "scripts/other": { jobs: "*", except: ["bbrn/parity"] },
  "mobile/workspace": { jobs: ["bbrn/parity", "unit/mobile-wallet"] },

  // Not a path — the resolver raises it when the diff is unreadable or past the page budget,
  // and when a changed path matches no unit at all. Both mean "we cannot reason", so both
  // fail open rather than silently booking nothing.
  "<unresolved>": { jobs: "*", why: "Unreadable diff, oversized diff, or an unclassified path." },
}

/** listFiles pages at 100; past this we cannot see the whole diff, so gating on it is unsafe. */
export const PAGE_BUDGET = 300

// ── Jobs ────────────────────────────────────────────────────────────────────────────────────
//
// One entry per thing that costs money. `workflow` adds that file (and everything it
// references) to the job's needs, so a suite's own definition books that suite — no separate
// CI-to-suite map. `needs` is what the job actually builds and runs, nothing transitive.

export const JOBS = {
  // ci-unit.yml — one matrix entry each. Today all four share a single condition, so an sdk
  // edit pays for address-registry's node-only tests.
  "unit/address-registry": {
    workflow: ".github/workflows/ci-unit.yml",
    needs: ["packages/backend/address-registry"],
  },
  "unit/zkmoney-api": {
    workflow: ".github/workflows/ci-unit.yml",
    needs: ["packages/backend/zkmoney-api"],
  },
  "unit/core-isolation": {
    workflow: ".github/workflows/ci-unit.yml",
    needs: ["packages/core", "scripts/core-isolation"],
    why: "Asserts core's dist/ does not transitively import contracts or @aztec runtime paths.",
  },
  "unit/mobile-wallet": {
    workflow: ".github/workflows/ci-unit.yml",
    needs: ["packages/mobile/wallet-mobile"],
    why: "vitest aliases @obsidion/sdk to source and resolves through the mobile forks, so the closure reaches bb-rn.js and foundation.",
  },

  // ci-postgres.yml
  "postgres/email-registry": {
    workflow: ".github/workflows/ci-postgres.yml",
    needs: ["packages/backend/email-registry"],
  },
  "postgres/account-service": {
    workflow: ".github/workflows/ci-postgres.yml",
    needs: ["packages/backend/account-service", "scripts/build"],
  },

  // ci-sandbox.yml. build-contracts is a fan-in: it publishes the artifact the rest download,
  // so it runs iff one of them does.
  "sandbox/build-contracts": {
    workflow: ".github/workflows/ci-sandbox.yml",
    runsWithAny: [
      "sandbox/contracts-unit",
      "sandbox/sdk-tests",
      "sandbox/fpc-helpers",
      "sandbox/front-core",
      "sandbox/web-wallet",
      "sandbox/web-wallet-e2e",
    ],
  },
  "sandbox/contracts-unit": {
    workflow: ".github/workflows/ci-sandbox.yml",
    needs: ["packages/contracts/test", "packages/contracts", "packages/core"],
    why: "vitest over packages/contracts/test — @obsidion/core and the artifact only, no sdk build.",
  },
  "sandbox/sdk-tests": {
    workflow: ".github/workflows/ci-sandbox.yml",
    needs: ["packages/sdk", "packages/backend/email-registry"],
    why: "email-registry is a live dependency: the job loads its schema and starts the service before any shard runs.",
  },
  "sandbox/fpc-helpers": {
    workflow: ".github/workflows/ci-sandbox.yml",
    needs: ["packages/backend"],
    why: "Reads the backend package itself — its src/, scripts/ and test/ — never the nine service sub-packages, which are their own units.",
  },
  "sandbox/front-core": {
    workflow: ".github/workflows/ci-sandbox.yml",
    needs: ["packages/front-core"],
  },
  "sandbox/web-wallet": {
    workflow: ".github/workflows/ci-sandbox.yml",
    needs: ["packages/web-wallet"],
  },
  "sandbox/web-wallet-e2e": {
    workflow: ".github/workflows/ci-sandbox.yml",
    needs: [
      "packages/web-wallet",
      "scripts/dev-env",
      "packages/backend",
      "packages/backend/address-registry",
      "packages/backend/email-registry",
      "packages/backend/account-service",
      "packages/backend/zkmoney-api",
    ],
    why: "sandbox:up starts anvil, an aztec node and every backend service, so the whole backend tree counts here — the only job for which it does.",
  },

  // ci-drift-guards.yml — one flag per job, as today.
  "drift/vk": {
    workflow: ".github/workflows/ci-drift-guards.yml",
    needs: [
      "packages/contracts/circuits/app_attest_chain",
      "packages/contracts/contracts/libs/app_attest_chain",
      "packages/core/src/constants",
      "packages/sdk/scripts/app-attest",
      "aztec-version-pin",
      "scripts/build",
    ],
    why: "Rebuilds the circuit with build_contracts.sh and diffs the checked-in VK.",
  },
  "drift/paylink": {
    workflow: ".github/workflows/ci-drift-guards.yml",
    needs: [
      "packages/contracts/contracts/paylink",
      "packages/contracts/contracts/libs/paylink_note",
      "packages/contracts/circuits/zkJWT",
      "packages/core/src/constants",
      "backend/deployed-contracts",
      "backend/paylink-freshness",
      "aztec-version-pin",
    ],
  },

  // ci-bb-rn.yml on macos-15. `workflow` covers the bbrn-* scripts and the simulator/xcode
  // pickers; bb-rn brings its own setup, so no shared action reaches it.
  "bbrn/parity": {
    workflow: ".github/workflows/ci-bb-rn.yml",
    needs: [
      "packages/mobile/aztec/bb-rn.js",
      "packages/mobile/bb-rn-tester",
      "packages/contracts/contracts/alpha/alpha_account",
    ],
  },

  // ci.yml's own gate. Any .github/ edit is held to actionlint, the graph invariants and the
  // decision-record diff; the suites above run only where the graph says the edit reaches them.
  "ci/checks": {
    needsAnyIn: ".github/",
    reportsAs: "ci-checks",
  },
}

// ── Aliases: one flag standing for several jobs ─────────────────────────────────────────────
//
// Every other consumer gates on a job output directly. `ci-unit.yml` runs its four suites as
// one matrix, and a matrix cannot skip individual entries, so all four still share a condition.
// Splitting that matrix is what deletes this table.

export const ALIASES = {
  unit_any: [
    "unit/address-registry",
    "unit/zkmoney-api",
    "unit/core-isolation",
    "unit/mobile-wallet",
  ],
}
