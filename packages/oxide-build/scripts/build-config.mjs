import { createHash } from "node:crypto"
import { existsSync, renameSync, statSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

// A package's build config, in `dir`, in a file named by its contents. Runs that build a package under other excludes
// (the e2e harness's oxide-client) run side by side in one checkout, so no two configs share a file: a config is
// written once, whole (a rename), and never changes after.
export function writeBuildConfig(dir, config) {
  const key = createHash("sha256").update(config).digest("hex").slice(0, 12)
  const file = resolve(dir, `tsconfig.wallet-build.${key}.json`)
  if (!existsSync(file)) {
    const partial = `${file}.${process.pid}`
    writeFileSync(partial, config)
    renameSync(partial, file)
  }
  return { file, key }
}

// The stamp in `dest` that says dest/ holds what the config `key` emits, one per config, so a cache restores it with
// dest/. Every config emits the same bytes for the files they share and a build only adds or replaces files, so one
// config's build never undoes another's.
export const buildStamp = (dest, key) => resolve(dest, `.wallet-build.${key}`)

// Whether dest/ is current for a config: its stamp is no older than `srcMtime`. Against the stamp, not dest/'s newest
// file, as another config's build makes dest/ newer without emitting what this config adds.
export const isCurrent = (stamp, srcMtime) =>
  existsSync(stamp) && srcMtime <= statSync(stamp).mtimeMs
