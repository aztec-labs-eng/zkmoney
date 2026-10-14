// Browser stub for node:child_process. Pulled into the bundle transitively via
// @aztec-labs/ethereum's L1 deploy helpers, which are never invoked in the browser
// benchmark. Any actual call throws rather than silently no-op'ing.
const nodeOnly = (name: string) => () => {
  throw new Error(`child_process.${name}() is a Node.js-only API and cannot be used in browser`)
}

export const spawn = nodeOnly("spawn")
export const spawnSync = nodeOnly("spawnSync")
export const exec = nodeOnly("exec")
export const execSync = nodeOnly("execSync")
export const execFile = nodeOnly("execFile")
export const execFileSync = nodeOnly("execFileSync")
export const fork = nodeOnly("fork")

export default { spawn, spawnSync, exec, execSync, execFile, execFileSync, fork }
