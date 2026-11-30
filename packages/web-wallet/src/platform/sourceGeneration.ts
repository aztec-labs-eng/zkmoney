import {
  SOURCE_GENERATION_PROTOCOL,
  type SourceAccountKeys,
  type SourceGenerationModule,
  type SourceGenerationSession,
} from "@obsidion/core/types"
import { aztecMajorOf, type NodeGenerations } from "@obsidion/front-core"
import { WebAuthnAlphaAuthProvider, type ObsidionAccount } from "@obsidion/sdk"
import type { WebWalletConfig } from "../config/env"
import { iosSettings } from "./barretenberg"
import type { SourceChainKeys } from "@obsidion/front-core"
import { rootSigner } from "@obsidion/wallet-features/flows/identity/rootSigner"
import { SESSION_ERRORS } from "./auth/sessionErrors"

/** Where the build serves each source generation's bundle, by Aztec major version. */
const BUNDLES: Readonly<Record<string, string>> = { "5": "generations/v5/index.js" }

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const modules = new Map<string, Promise<SourceGenerationModule>>()

/** The bundle built for Aztec `major`, loaded once. */
export function loadSourceGeneration(major: string): Promise<SourceGenerationModule> {
  let loaded = modules.get(major)
  if (!loaded) {
    loaded = importBundle(major)
    modules.set(major, loaded)
    loaded.catch(() => modules.delete(major))
  }
  return loaded
}

async function importBundle(major: string): Promise<SourceGenerationModule> {
  const path = BUNDLES[major]
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
  if (!path) throw new Error(`This build cannot read an Aztec ${major} network`)
  // From the app's root, not the current route's.
  const root = new URL(import.meta.env.BASE_URL, window.location.origin)
  const module = (await import(
    /* @vite-ignore */ new URL(path, root).href
  )) as SourceGenerationModule
  return checkedModule(major, module)
}

/** `module`, if it serves this build's protocol for Aztec `major`. */
export function checkedModule(major: string, module: SourceGenerationModule) {
  if (module.protocol !== SOURCE_GENERATION_PROTOCOL)
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    throw new Error(
      `The Aztec ${major} bundle speaks protocol ${module.protocol}, ` +
        `not ${SOURCE_GENERATION_PROTOCOL}`,
    )
  if (aztecMajorOf(module.aztecVersion) !== major)
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    throw new Error(`The Aztec ${major} bundle is built for Aztec ${module.aztecVersion}`)
  return module
}

type SourceSign = SourceAccountKeys["passkey"]["sign"]

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
let signThrough: ((sign: SourceSign) => SourceSign) | undefined
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
let signerTurn: Promise<unknown> = Promise.resolve()

/**
 * Runs `step` with every passkey prompt of a source generation going through `wrap`. Runs share
 * one session's keys, so each step waits for the one before it.
 */
export function withSourceSigner<T>(
  wrap: (sign: SourceSign) => SourceSign,
  step: () => Promise<T>,
): Promise<T> {
  const run = signerTurn.then(async () => {
    signThrough = wrap
    try {
      return await step()
    } finally {
      signThrough = undefined
    }
  })
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
  signerTurn = run.catch(() => {})
  return run
}

/** The identity's keys on an older network, in the plain form a source generation takes. */
export async function sourceAccountKeys(
  account: ObsidionAccount,
  auth: SourceChainKeys,
): Promise<SourceAccountKeys> {
  const { secretKey, root, provider } = await rootSigner(account, auth, SESSION_ERRORS)
  if (!(provider instanceof WebAuthnAlphaAuthProvider))
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    throw new Error("The old network is read with the account's passkey")
  const sign: SourceSign = (challenge) => provider.signChallenge(Buffer.from(challenge))
  return {
    secretKey: secretKey.toString(),
    passkey: {
      publicKey: { x: `0x${root.slice(0, 64)}`, y: `0x${root.slice(64)}` },
      sign: (challenge) => (signThrough?.(sign) ?? sign)(challenge),
    },
  }
}

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const sessions = new Map<string, Promise<SourceGenerationSession>>()

/**
 * The account on another generation's rollup: one session per node and root key for the page's
 * lifetime. Its account derives from the root key, not this generation's address, which a backup
 * add moves; a second session would find the rollup's PXE store held by the first.
 */
export async function openSourceGenerationSession(
  page: SourcePage,
  nodeUrl: string,
  account: ObsidionAccount,
  auth: SourceChainKeys,
  load = loadSourceGeneration,
): Promise<SourceGenerationSession> {
  const keys = await sourceAccountKeys(account, auth)
  const { x, y } = keys.passkey.publicKey
  const key = `${nodeUrl}\n${x}${y}`
  let session = sessions.get(key)
  if (!session) {
    session = open(page, nodeUrl, keys, load)
    sessions.set(key, session)
    session.catch(() => sessions.delete(key))
  }
  return session
}

/** The config a source generation's session opens over, and the page's node reads. */
export type SourcePage = {
  config: WebWalletConfig
  chain: { nodeGenerations: Pick<NodeGenerations, "major" | "isOther"> }
}

async function open(
  { config, chain }: SourcePage,
  nodeUrl: string,
  account: SourceAccountKeys,
  load: typeof loadSourceGeneration,
) {
  const rollup = config.sourceRollups?.find((r) => r.nodeUrl === nodeUrl)
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
  if (!rollup) throw new Error(`No profile version names the node ${nodeUrl}`)
  const module = await load(await chain.nodeGenerations.major(nodeUrl))
  return module.open({
    account,
    nodeUrl,
    nodeApiKey: config.sourceRollupApiKey,
    l1RpcUrl: config.l1RpcUrl,
    l1ChainId: config.l1ChainId,
    network: config.network,
    contracts: rollup.contracts,
    artifacts: rollup.artifacts,
    proverEnabled: config.proverEnabled,
    bb: iosSettings(),
  })
}
