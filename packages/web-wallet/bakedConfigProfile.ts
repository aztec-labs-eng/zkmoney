import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { Plugin } from "vite"
import {
  ConfigProfileError,
  fetchConfigProfile,
  parseServedFeatures,
  parseServedProfile,
  resolveWalletProfileDocument,
  type ConfigProfile,
} from "@obsidion/config-client"
import { WalletError } from "@obsidion/core/errors"
import { assertProfilePolicy, parseNetwork } from "./src/config/profilePolicy.js"

export const BAKED_PROFILE_MODULE_ID = "virtual:baked-config-profile"
const RESOLVED_ID = "\0" + BAKED_PROFILE_MODULE_ID
export const BAKED_FEATURES_MODULE_ID = "virtual:baked-features"
const RESOLVED_FEATURES_ID = "\0" + BAKED_FEATURES_MODULE_ID

export interface BakedProfileStamp {
  profileId: string
  network: string
  current: string
  publishedAt: string
  expiresAt: string | null
  currentVersionGitSha: string | null
  sha256: string
}

export interface BakedProfile {
  payload: string
  stamp: BakedProfileStamp
}

type Env = Record<string, string | undefined>

export async function bakeConfigProfile(
  env: Env,
  fetchImpl?: typeof fetch,
): Promise<BakedProfile | undefined> {
  const file = env.VITE_BAKED_CONFIG_PROFILE_FILE
  const source = file || env.VITE_CONFIG_PROFILE_URL
  if (!source) return undefined
  const expectedProfileId = env.VITE_CONFIG_EXPECTED_PROFILE_ID
  if (!expectedProfileId) {
    throw new Error(
      `${file ? "VITE_BAKED_CONFIG_PROFILE_FILE" : "VITE_CONFIG_PROFILE_URL"} is set but ` +
        "VITE_CONFIG_EXPECTED_PROFILE_ID is not — the baked profile cannot be checked against an " +
        "identity",
    )
  }
  const network = parseNetwork(env.VITE_NETWORK)
  let profile: ConfigProfile
  let payload: string
  if (file) {
    payload = readFileSync(file, "utf8")
    try {
      profile = parseServedProfile(JSON.parse(payload))
    } catch (e) {
      throw new Error(`${file}: ${(e as Error).message}`)
    }
  } else {
    const fetched = await fetchProfile(source, fetchImpl)
    if (!fetched) return undefined
    profile = fetched
    payload = JSON.stringify(profile)
  }
  const resolved = resolveWalletProfileDocument(profile, {
    source: `profile at ${source}`,
    expectedProfileId,
    network,
  })
  assertProfilePolicy(resolved, network)
  return {
    payload,
    stamp: {
      profileId: profile.profileId,
      network: profile.network,
      current: profile.current,
      publishedAt: profile.publishedAt,
      expiresAt: profile.expiresAt ?? null,
      currentVersionGitSha: resolved.version.gitSha ?? null,
      sha256: createHash("sha256").update(payload).digest("hex"),
    },
  }
}

async function fetchProfile(
  profileUrl: string,
  fetchImpl: typeof fetch | undefined,
): Promise<ConfigProfile | undefined> {
  try {
    return await fetchConfigProfile(profileUrl, { fetchImpl })
  } catch (e) {
    if (e instanceof ConfigProfileError && e.code === "NOT_FOUND") {
      console.warn(
        `[bakedConfigProfile] ${profileUrl} does not exist yet — building with no baked profile`,
      )
      return undefined
    }
    throw new Error(`${profileUrl}: ${(e as Error).message}`)
  }
}

export interface BakedFeatures {
  payload: string
  stamp: { profileId: string; publishedAt: string | null; sha256: string }
}

export const COMMITTED_FEATURES_DIR = fileURLToPath(
  new URL("../backend/config-service/features/", import.meta.url),
)

export function bakeFeatures(env: Env, dir = COMMITTED_FEATURES_DIR): BakedFeatures | undefined {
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

export function renderBakedProfileModule(payload: string | undefined): string {
  if (payload === undefined) return "export default undefined\n"
  return `export default JSON.parse(${JSON.stringify(payload)})\n`
}

export interface BakedConfigProfileOptions {
  fetchImpl?: typeof fetch
}

export function bakedConfigProfile(options: BakedConfigProfileOptions = {}): Plugin {
  let env: Env = {}
  let command: "build" | "serve" = "serve"
  let baked: BakedProfile | undefined
  let bakedFeatures: BakedFeatures | undefined

  return {
    name: "obsidion-baked-config-profile",
    configResolved(config) {
      env = config.env as Env
      command = config.command
    },
    async buildStart() {
      if (command !== "build") return
      try {
        baked = await bakeConfigProfile(env, options.fetchImpl)
      } catch (e) {
        throw new Error(`cannot bake the config profile: ${(e as Error).message}`)
      }
      try {
        bakedFeatures = bakeFeatures(env)
      } catch (e) {
        throw new WalletError(
          "config.invalid",
          `cannot bake the features document: ${(e as Error).message}`,
          { cause: e },
        )
      }
    },
    resolveId(id) {
      if (id === BAKED_PROFILE_MODULE_ID) return RESOLVED_ID
      if (id === BAKED_FEATURES_MODULE_ID) return RESOLVED_FEATURES_ID
    },
    load(id) {
      if (id === RESOLVED_ID) return renderBakedProfileModule(baked?.payload)
      if (id === RESOLVED_FEATURES_ID) return renderBakedProfileModule(bakedFeatures?.payload)
    },
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "build-target.json",
        source: JSON.stringify(
          {
            VITE_NETWORK: env.VITE_NETWORK ?? "",
            VITE_CONFIG_PROFILE_URL: env.VITE_CONFIG_PROFILE_URL ?? "",
            VITE_CONFIG_EXPECTED_PROFILE_ID: env.VITE_CONFIG_EXPECTED_PROFILE_ID ?? "",
            VITE_DESKTOP_BUILD: env.VITE_DESKTOP_BUILD ?? "",
            bakedProfile: baked?.stamp ?? null,
            bakedFeatures: bakedFeatures?.stamp ?? null,
          },
          null,
          2,
        ),
      })
    },
  }
}
