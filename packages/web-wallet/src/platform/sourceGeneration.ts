import {
  connectSourceGeneration,
  SOURCE_GENERATION_PROTOCOL,
  type SourceAccountKeys,
  type SourceGenerationModule,
  type SourceGenerationSession,
} from "@obsidion/core/types"
import { createNode, WebAuthnAlphaAuthProvider, type ObsidionAccount } from "@obsidion/sdk"
import { getConfig } from "../config/env"
import { getAuthService } from "./auth/useAuthenticator"

/** Where the build serves each source generation's worker, by Aztec major version. */
const BUNDLES: Readonly<Record<string, string>> = { "5": "generations/v5/worker.js" }

const majorOf = (version: string) => version.replace(/^v/, "").split(".")[0]!

const majors = new Map<string, Promise<string>>()

/** The Aztec major version a node runs. `getNodeInfo` reads the same on every version. */
export function nodeAztecMajor(nodeUrl: string): Promise<string> {
  let major = majors.get(nodeUrl)
  if (!major) {
    const config = getConfig()
    major = createNode(nodeUrl, nodeUrl === config.nodeUrl ? config.nodeApiKey : undefined)
      .getNodeInfo()
      .then((info) => majorOf(info.nodeVersion))
    majors.set(nodeUrl, major)
    major.catch(() => majors.delete(nodeUrl))
  }
  return major
}

/** Whether `nodeUrl` runs another Aztec major version than the active node. */
export async function isOtherGeneration(nodeUrl: string): Promise<boolean> {
  const [source, active] = await Promise.all([
    nodeAztecMajor(nodeUrl),
    nodeAztecMajor(getConfig().nodeUrl),
  ])
  return source !== active
}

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
  if (!path) throw new Error(`This build cannot read an Aztec ${major} network`)
  // From the app's root, not the current route's.
  const root = new URL(import.meta.env.BASE_URL, window.location.origin)
  // The generation runs in its own worker, so its PXE and proving stay off the page's thread.
  const worker = new Worker(new URL(path, root), { type: "module", name: `aztec-v${major}` })
  const failed = new Promise<never>((_, reject) =>
    worker.addEventListener("error", (event) =>
      reject(new Error(`The Aztec ${major} worker failed to start: ${event.message}`)),
    ),
  )
  const module = await Promise.race([connectSourceGeneration(worker), failed])
  return checkedModule(major, module)
}

/** `module`, if it serves this build's protocol for Aztec `major`. */
export function checkedModule(major: string, module: SourceGenerationModule) {
  if (module.protocol !== SOURCE_GENERATION_PROTOCOL)
    throw new Error(
      `The Aztec ${major} bundle speaks protocol ${module.protocol}, ` +
        `not ${SOURCE_GENERATION_PROTOCOL}`,
    )
  if (majorOf(module.aztecVersion) !== major)
    throw new Error(`The Aztec ${major} bundle is built for Aztec ${module.aztecVersion}`)
  return module
}

/** The unlocked account's keys, in the plain form a source generation takes. */
export async function sourceAccountKeys(account: ObsidionAccount): Promise<SourceAccountKeys> {
  const secretKey = await getAuthService().getSecretKey()
  if (!secretKey) throw new Error("Unlock the wallet to read the old network")
  const auth = account.getAuthProvider()
  if (!(auth instanceof WebAuthnAlphaAuthProvider))
    throw new Error("The old network is read with the account's passkey")
  const [x, y] = await auth.getPubkeys()
  return {
    secretKey: secretKey.toString(),
    passkey: {
      publicKey: { x: `0x${x.toString("hex")}`, y: `0x${y.toString("hex")}` },
      sign: (challenge) => auth.signChallenge(Buffer.from(challenge)),
    },
  }
}

const sessions = new Map<string, Promise<SourceGenerationSession>>()

/** The account on another generation's rollup: one session per node for the page's lifetime. */
export function openSourceGenerationSession(
  nodeUrl: string,
  account: ObsidionAccount,
): Promise<SourceGenerationSession> {
  const key = `${nodeUrl}\n${account.getAddress()}`
  let session = sessions.get(key)
  if (!session) {
    session = open(nodeUrl, account)
    sessions.set(key, session)
    session.catch(() => sessions.delete(key))
  }
  return session
}

async function open(nodeUrl: string, account: ObsidionAccount) {
  const config = getConfig()
  const rollup = config.sourceRollups?.find((r) => r.nodeUrl === nodeUrl)
  if (!rollup) throw new Error(`No profile version names the node ${nodeUrl}`)
  const module = await loadSourceGeneration(await nodeAztecMajor(nodeUrl))
  return module.open({
    account: await sourceAccountKeys(account),
    nodeUrl,
    l1RpcUrl: config.l1RpcUrl,
    l1ChainId: config.l1ChainId,
    network: config.network,
    contracts: rollup.contracts,
    proverEnabled: config.proverEnabled,
  })
}
