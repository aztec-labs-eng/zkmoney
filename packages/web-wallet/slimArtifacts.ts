import { readFileSync } from "node:fs"
import type { Plugin } from "vite"

const SLIM_SOURCES = [
  /\/node_modules\/@aztec-labs\/(?:protocol-contracts|standard-contracts|accounts)\/artifacts[^/]*\/[^/]+\.json$/,
  /\/packages\/contracts\/(?:src|dist)\/artifacts\/target\/[^/]+\/[^/]+\.json$/,
]

export function isSlimSource(file: string): boolean {
  const path = file.split("?")[0].replaceAll("\\", "/")
  return SLIM_SOURCES.some((source) => source.test(path))
}

type CompiledFunction = Record<string, unknown> & { bytecode?: unknown }
type CompiledContract = Record<string, unknown> & { functions: CompiledFunction[] }

export function isCompiledContract(json: unknown): json is CompiledContract {
  if (typeof json !== "object" || json === null) return false
  const artifact = json as Record<string, unknown>
  return Array.isArray(artifact.functions) && ("file_map" in artifact || "fileMap" in artifact)
}

export function slimContractArtifact<T extends CompiledContract>(artifact: T): T {
  return {
    ...artifact,
    ...("file_map" in artifact ? { file_map: {} } : {}),
    ...("fileMap" in artifact ? { fileMap: {} } : {}),
    functions: artifact.functions.map((fn) => ({
      ...fn,
      ...("debug_symbols" in fn ? { debug_symbols: "" } : {}),
      ...("debugSymbols" in fn ? { debugSymbols: "" } : {}),
    })),
  }
}

export function slimArtifacts(): Plugin {
  return {
    name: "slim-artifacts",
    apply: "build",
    enforce: "pre",
    load(id) {
      if (!isSlimSource(id)) return null
      const json: unknown = JSON.parse(readFileSync(id.split("?")[0], "utf8"))
      return isCompiledContract(json) ? JSON.stringify(slimContractArtifact(json)) : null
    },
  }
}

export function slimArtifactsIfAsked(
  env: Record<string, string | undefined> = process.env,
): Plugin[] {
  return env.STRIP_CONTRACT_DEBUG === "true" ? [slimArtifacts()] : []
}
