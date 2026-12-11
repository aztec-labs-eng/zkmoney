// Rules over package manifests and compiler options that check-package-graph.mjs applies. Each takes
// plain data and returns its errors, one string each.

const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]

/** The layered chain, lowest first. A chain package depends on no chain package above it. */
export const CHAIN = [
  "@obsidion/core",
  "@obsidion/contracts",
  "@obsidion/sdk",
  "@obsidion/front-core",
  "@obsidion/wallet-features",
  "@obsidion/web-wallet",
]
/** Packages beside the chain on core: they depend on no chain package but core, and the chain below
 * wallet-features never depends on them. */
export const BESIDE = ["@obsidion/config-client", "@obsidion/passkey-web"]
const BELOW_BESIDE = ["@obsidion/contracts", "@obsidion/sdk", "@obsidion/front-core"]

/** Each dependency that breaks the layering, given each package's declared dependency names. */
export function layeringErrors(dependenciesByName) {
  const errors = []
  for (const [name, dependencies] of dependenciesByName) {
    const rank = CHAIN.indexOf(name)
    for (const dependency of dependencies) {
      if (dependency === name) continue
      const target = CHAIN.indexOf(dependency)
      if (rank >= 0 && target > rank)
        errors.push(`${name} depends on ${dependency}, which sits above it in the chain`)
      if (BELOW_BESIDE.includes(name) && BESIDE.includes(dependency))
        errors.push(`${name} depends on ${dependency}, which sits beside the chain on core`)
      if (BESIDE.includes(name) && target > 0)
        errors.push(`${name} sits beside the chain on core but depends on ${dependency}`)
    }
  }
  return errors
}

/** The Aztec release in the root `update-versions` script, which bootstrap also installs. */
export function aztecRelease(rootManifest) {
  return /--newVersion v?(\S+)/.exec(rootManifest.scripts?.["update-versions"] ?? "")?.[1]
}

/** Each `@aztec-labs/*` dependency of a manifest that is not exactly the Aztec release. */
export function aztecPinErrors(path, manifest, release) {
  const errors = []
  for (const field of DEPENDENCY_FIELDS)
    for (const [dependency, range] of Object.entries(manifest[field] ?? {}))
      if (dependency.startsWith("@aztec-labs/") && range !== release)
        errors.push(`${path} pins ${dependency} at ${range}, not the Aztec release ${release}`)
  return errors
}

const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/

/** The test files a `test` script names one by one, not by a glob or a directory. */
export function listedTestFiles(script) {
  return (script ?? "")
    .split(/[\s;&|]+/)
    .map((word) => word.replace(/^["']|["']$/g, ""))
    .filter((word) => TEST_FILE.test(word) && !/[*?[{]/.test(word))
}

const LOCKFILES = ["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "bun.lock", "bun.lockb"]

/**
 * Membership errors for the tracked package.json paths under packages/: each directory holding one
 * is a workspace member or one of nonMembers, and no member holds an npm, Yarn or Bun lockfile.
 * memberDirs and nonMembers are repo-relative directories.
 */
export function membershipErrors(trackedFiles, memberDirs, nonMembers) {
  const errors = []
  const members = new Set(memberDirs)
  const dirOf = (file) => file.slice(0, file.lastIndexOf("/"))
  for (const file of trackedFiles) {
    const dir = dirOf(file)
    const name = file.slice(dir.length + 1)
    if (name === "package.json" && !members.has(dir) && !nonMembers.has(dir))
      errors.push(`${dir} has a package.json but is not in pnpm-workspace.yaml`)
    if (LOCKFILES.includes(name) && members.has(dir))
      errors.push(`${file}: a workspace package installs through the root pnpm lockfile`)
  }
  for (const dir of nonMembers.keys())
    if (members.has(dir)) errors.push(`${dir} is a workspace member: drop it from the non-member list`)
    else if (!trackedFiles.includes(`${dir}/package.json`))
      errors.push(`${dir} has no package.json: drop it from the non-member list`)
  return errors
}

/** The checks every package's compiler options keep on (@obsidion/lint-config/tsconfig.strict.json). */
export const STRICT_FLAGS = [
  "strict",
  "noUnusedLocals",
  "noUnusedParameters",
  "noFallthroughCasesInSwitch",
  "verbatimModuleSyntax",
  "isolatedModules",
]

/**
 * Strictness errors, given each package's effective compiler options (undefined when it has no
 * tsconfig.json) and the packages not yet held to it.
 */
export function strictnessErrors(optionsByName, exempt) {
  const errors = []
  for (const [name, options] of optionsByName) {
    if (options === undefined) {
      if (exempt.has(name)) errors.push(`${name} has no tsconfig.json: drop it from the strictness exemptions`)
      continue
    }
    const off = STRICT_FLAGS.filter((flag) => options[flag] !== true)
    if (off.length && !exempt.has(name))
      errors.push(`${name} turns off ${off.join(", ")}: extend @obsidion/lint-config/tsconfig.strict.json`)
    if (!off.length && exempt.has(name))
      errors.push(`${name} meets tsconfig.strict.json: drop it from the strictness exemptions`)
  }
  for (const name of exempt.keys())
    if (!optionsByName.has(name)) errors.push(`${name} is not a workspace package: drop it from the strictness exemptions`)
  return errors
}
