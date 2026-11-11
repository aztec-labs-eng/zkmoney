import { statSync } from "fs"
import { fileURLToPath } from "url"
import { resolve } from "path"
import { checkFeatureChains } from "./checkFeatureChains.ts"
import {
  DEFAULT_FEATURES_DIR,
  FeaturesLoadError,
  type LoadedFeatures,
  checkOxideRoles,
  fetchProfileTarget,
  loadFeaturesDir,
  loadFeaturesFile,
} from "./features.ts"

/**
 * `pnpm validate:features [paths…] [--profile-url <url> [--chain]]`. Offline it checks each
 * document strictly. `--profile-url` also resolves its Oxide roles in that profile's pinned
 * deployment, and `--chain` reads every chain, contract and token it names.
 */

export function loadFeaturesPaths(paths: string[]): {
  loaded: LoadedFeatures[]
  errors: FeaturesLoadError[]
} {
  const loaded: LoadedFeatures[] = []
  const errors: FeaturesLoadError[] = []
  for (const path of paths) {
    try {
      if (statSync(path).isDirectory()) loaded.push(...loadFeaturesDir(path).values())
      else loaded.push(loadFeaturesFile(path))
    } catch (e) {
      if (e instanceof FeaturesLoadError) errors.push(e)
      else throw e
    }
  }
  return { loaded, errors }
}

async function main() {
  const paths: string[] = []
  let profileUrl: string | undefined
  let chain = false
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === "--") continue
    if (arg === "--profile-url") profileUrl = argv[++i]
    else if (arg === "--chain") chain = true
    else paths.push(arg)
  }
  if (chain && !profileUrl) throw new Error("--chain needs --profile-url")
  const { loaded, errors } = loadFeaturesPaths(paths.length ? paths : [DEFAULT_FEATURES_DIR])
  for (const err of errors) console.error(`FAIL ${err.message}`)
  if (profileUrl && loaded.length !== 1)
    throw new Error("--profile-url checks exactly one features document")
  let failed = errors.length > 0
  for (const { document, path } of loaded) {
    const problems: string[] = []
    if (profileUrl) {
      const target = await fetchProfileTarget(document, profileUrl)
      problems.push(...(await checkOxideRoles(document, target)))
      if (chain) {
        const { errors: chainErrors, warnings } = await checkFeatureChains(document, target)
        for (const warning of warnings) console.warn(`WARN ${path}: ${warning}`)
        problems.push(...chainErrors)
      }
    }
    for (const problem of problems) console.error(`FAIL ${path}: ${problem}`)
    if (problems.length) failed = true
    else
      console.log(
        `OK  ${path} (${document.profileId}: ${
          Object.keys(document.features).join(",") || "no features"
        })`,
      )
  }
  if (failed) process.exit(1)
  if (loaded.length === 0) {
    console.error("no features documents found")
    process.exit(1)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`FAIL ${(e as Error).message}`)
    process.exit(1)
  })
}
