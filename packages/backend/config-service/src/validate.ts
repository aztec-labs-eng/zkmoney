import { statSync } from "fs"
import { fileURLToPath } from "url"
import { resolve } from "path"
import {
  DEFAULT_PROFILES_DIR,
  type LoadedProfile,
  ProfileLoadError,
  loadProfileFile,
  loadProfilesDir,
} from "./profiles.ts"

/**
 * `pnpm validate [paths…]`; no args validates the package profiles/ directory. CI and the publish
 * path both run through this — one implementation of the rules.
 */

const describeProfile = ({ profile, path }: LoadedProfile): string =>
  `${path} (${profile.profileId}, versions=${Object.keys(profile.versions).join(",")})`

export function validatePaths(paths: string[]): { ok: string[]; errors: ProfileLoadError[] } {
  const ok: string[] = []
  const errors: ProfileLoadError[] = []
  for (const p of paths) {
    try {
      if (statSync(p).isDirectory()) {
        for (const loaded of loadProfilesDir(p).values()) ok.push(describeProfile(loaded))
      } else {
        ok.push(describeProfile(loadProfileFile(p)))
      }
    } catch (e) {
      if (e instanceof ProfileLoadError) errors.push(e)
      else throw e
    }
  }
  return { ok, errors }
}

function main() {
  const args = process.argv.slice(2)
  const paths = args.length > 0 ? args : [DEFAULT_PROFILES_DIR]
  const { ok, errors } = validatePaths(paths)
  for (const line of ok) console.log(`OK  ${line}`)
  for (const err of errors) console.error(`FAIL ${err.message}`)
  if (errors.length > 0) process.exit(1)
  if (ok.length === 0) {
    console.error("no profile documents found")
    process.exit(1)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
