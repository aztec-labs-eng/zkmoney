/**
 * The features document a page's build bakes in: the copy `loadWalletFeatures` boots on when the
 * store is unreachable. Node-only, so it is the `/bake` subpath and the package root never loads it.
 */
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { WalletError } from "@obsidion/core/errors"
import type { ProfileNetwork } from "../schema.js"
import { parseServedFeatures } from "./document.js"

export const BAKED_FEATURES_MODULE_ID = "virtual:baked-features"
const RESOLVED_ID = "\0" + BAKED_FEATURES_MODULE_ID

type Env = Record<string, string | undefined>

export interface BakedFeatures {
  payload: string
  stamp: { profileId: string; publishedAt: string | null; sha256: string }
}

/** Where the committed features documents are: `<profileId>.json`, as the store publishes them. */
export const COMMITTED_FEATURES_DIR = fileURLToPath(
  new URL("../../../backend/config-service/features/", import.meta.url),
)

export interface BakeFeaturesOptions {
  /** The front's own reading of `VITE_NETWORK`. */
  parseNetwork: (raw: string | undefined) => ProfileNetwork
  dir?: string
}

/**
 * The committed features document of `VITE_CONFIG_EXPECTED_PROFILE_ID`, byte for byte, from the
 * build's own commit, with the checks the wallet runs at boot. A profile with no committed document
 * bakes nothing.
 */
export function bakeFeatures(
  env: Env,
  { parseNetwork, dir = COMMITTED_FEATURES_DIR }: BakeFeaturesOptions,
): BakedFeatures | undefined {
  const profileId = env.VITE_CONFIG_EXPECTED_PROFILE_ID
  if (!profileId) return undefined
  const file = join(dir, `${profileId}.json`)
  if (!existsSync(file)) return undefined
  const payload = readFileSync(file, "utf8")
  const expected = { profileId, network: parseNetwork(env.VITE_NETWORK) }
  let served: ReturnType<typeof parseServedFeatures>
  try {
    served = parseServedFeatures(JSON.parse(payload), { expected })
  } catch (e) {
    throw new WalletError("config.invalid", `${file}: ${(e as Error).message}`, { cause: e })
  }
  const { document } = served
  return {
    payload,
    stamp: {
      profileId: document.profileId,
      publishedAt: document.publishedAt ?? null,
      sha256: createHash("sha256").update(payload).digest("hex"),
    },
  }
}

/**
 * The virtual module's source. `JSON.parse` of a string literal, never an object literal: an own
 * `__proto__` key in a literal would become the prototype.
 */
export function renderBakedFeaturesModule(payload: string | undefined): string {
  if (payload === undefined) return "export default undefined\n"
  return `export default JSON.parse(${JSON.stringify(payload)})\n`
}

/**
 * Serves `virtual:baked-features` to a page's Vite build, typed by its shape so this package takes
 * no bundler dependency. `vite dev` bakes nothing, and the module still resolves.
 */
export function bakedFeaturesPlugin(options: BakeFeaturesOptions) {
  let env: Env = {}
  let command = "serve"
  let baked: BakedFeatures | undefined
  return {
    name: "obsidion-baked-features",
    configResolved(config: { env: Env; command: string }) {
      env = config.env
      command = config.command
    },
    buildStart() {
      if (command !== "build") return
      try {
        baked = bakeFeatures(env, options)
      } catch (e) {
        throw new WalletError(
          "config.invalid",
          `cannot bake the features document: ${(e as Error).message}`,
          { cause: e },
        )
      }
    },
    resolveId(id: string) {
      return id === BAKED_FEATURES_MODULE_ID ? RESOLVED_ID : undefined
    },
    load(id: string) {
      return id === RESOLVED_ID ? renderBakedFeaturesModule(baked?.payload) : undefined
    },
  }
}
