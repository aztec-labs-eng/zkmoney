import {
  SOURCE_GENERATION_PROTOCOL,
  type SourceAccountKeys,
  type SourceGenerationModule,
  type SourceGenerationSession,
} from "@obsidion/core/types"
import { aztecMajorOf, type NodeGenerations } from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"
import { WebAuthnAlphaAuthProvider, type ObsidionAccount } from "@obsidion/sdk"
import type { WebWalletConfig } from "../config/env"
import { iosSettings } from "./barretenberg"
import type { SourceChainKeys } from "@obsidion/front-core"
import { rootSigner } from "@obsidion/wallet-features/flows/identity/rootSigner"

const BUNDLES: Readonly<Record<string, string>> = { "5": "generations/v5/index.js" }

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const modules = new Map<string, Promise<SourceGenerationModule>>()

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
  if (!path) {
    throw new WalletError(
      "migration.generationUnsupported",
      `This build cannot read an Aztec ${major} network`,
    )
  }
  const root = new URL(import.meta.env.BASE_URL, window.location.origin)
  const module = (await import(
    /* @vite-ignore */ new URL(path, root).href
  )) as SourceGenerationModule
  return checkedModule(major, module)
}

export function checkedModule(major: string, module: SourceGenerationModule) {
  if (module.protocol !== SOURCE_GENERATION_PROTOCOL) {
    throw new WalletError(
      "migration.generationUnsupported",
      `The Aztec ${major} bundle speaks protocol ${module.protocol}, ` +
        `not ${SOURCE_GENERATION_PROTOCOL}`,
    )
  }
  if (aztecMajorOf(module.aztecVersion) !== major) {
    throw new WalletError(
      "migration.generationUnsupported",
      `The Aztec ${major} bundle is built for Aztec ${module.aztecVersion}`,
    )
  }
  return module
}

type SourceSign = SourceAccountKeys["passkey"]["sign"]

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
let signThrough: ((sign: SourceSign) => SourceSign) | undefined
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
let signerTurn: Promise<unknown> = Promise.resolve()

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
  signerTurn = Promise.allSettled([run])
  return run
}

export async function sourceAccountKeys(
  account: ObsidionAccount,
  auth: SourceChainKeys,
): Promise<SourceAccountKeys> {
  const { secretKey, root, provider } = await rootSigner(account, auth)
  if (!(provider instanceof WebAuthnAlphaAuthProvider)) {
    throw new WalletError("invariant", "The old network is read with the account's passkey")
  }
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
  if (!rollup)
    throw new WalletError("config.invalid", `No profile version names the node ${nodeUrl}`)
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
