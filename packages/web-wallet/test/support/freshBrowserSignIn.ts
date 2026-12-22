import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { AnchorTier, CandidateProbe, Page } from "@obsidion/front-core"
import { getContractAddress } from "viem"
import { afterEach, beforeEach, vi } from "vitest"
import type { WebSignIn } from "../../src/app/signInDeps"
import { commitSecret, handOffAccount } from "../../src/session/session"
import { WebAlphaAuthService } from "../../src/platform/auth/WebAlphaAuthService"
import { recordingAccounts } from "./accountRecord"
import { fakeReads } from "./fakeReads"
import { FakePasskeyCeremony } from "./fakePasskeyCeremony"
import { testPage, pageOver, testPlatform, closeTestSession } from "./page"
import { recoveryLogsHolding } from "./recoveryLogs"
import { openTestSession } from "./session"

export const h = {
  service: undefined as unknown,
  readNameOf: vi.fn(),
  getCode: vi.fn(),
  readAuthKeys: vi.fn(),
  generations: undefined as unknown,
}

const FACTORY = `0x${"11".repeat(20)}` as const
export const NAME = `0x${"ab".repeat(32)}`
export const NAMELESS = `0x${"0".repeat(64)}`
export const unnamedGenerations = {
  reader: {
    readNameOf: async () => NAMELESS,
    readAccountMetadataRegistry: async () => `0x${"23".repeat(20)}`,
    readUserRecord: async () => null,
    readNamePortalRegistry: async () => `0x${"22".repeat(20)}`,
    readFactoryImplementation: async () => getContractAddress({ from: FACTORY, nonce: 1n }),
  },
  registry: `0x${"22".repeat(20)}`,
  rollupVersion: "1",
  catalog: [
    {
      fpcAddress: `0x${"0b".repeat(32)}`,
      accountFactory: FACTORY,
      namePortal: `0x${"11".repeat(19)}ee`,
      rollupVersion: "1",
    },
  ],
}
const installedReader = {
  readNameOf: h.readNameOf,
  getCode: h.getCode,
  readAuthKeysCounted: async (account: string, max: number) => {
    const entries = await h.readAuthKeys(account, max)
    return { entries, authKeyCount: entries.length }
  },
}

const { composeWireNameHash, deriveBootstrapKey, MAX_PASSKEY_CANDIDATES, readInstalledPasskeyKey } =
  await import("@obsidion/front-core")

export const ADDR = `0x${"aa".repeat(32)}`
export const nameAlice = () => {
  h.generations = {
    ...unnamedGenerations,
    reader: {
      ...unnamedGenerations.reader,
      readNameOf: async () => composeWireNameHash("alice", "zkmoney.eth"),
      readUserRecord: async () => ({ l2Address: ADDR, rollupVersion: 1n }),
    },
  }
}
export let accounts = recordingAccounts()
export const signInDeps: WebSignIn = {
  get accounts() {
    return accounts
  },
  get session() {
    const { device, page } = openTestSession()
    return { auth: h.service as never, device, page }
  },
  commit: commitSecret,
  handOff: handOffAccount,
}
const { predictAccountAddressLocally } = await import("@obsidion/l1-contracts/account.js")
export const accountOf = (secret: Fr) =>
  predictAccountAddressLocally(FACTORY, deriveBootstrapKey(secret).address)

export const account = {
  getAddress: () => ({ toString: () => ADDR }),
  getCompleteAddress: () => ({ toString: () => `${ADDR}:complete` }),
}
const oxideTuple = async () => ({
  accountFactory: `0x${"11".repeat(20)}`,
  registry: `0x${"22".repeat(20)}`,
  ensDomain: "zkmoney.eth",
})
export const page = {
  config: { rpId: "localhost" },
  platform: testPlatform(),
  chain: fakeReads({ oxideTuple }),
  oxideGenerations: async () => h.generations ?? unnamedGenerations,
  readAuthKeys: (account: string) =>
    installedReader.readAuthKeysCounted(account, MAX_PASSKEY_CANDIDATES),
  readInstalledPasskeyKey: (
    ...[masterKeys, pubkeyCandidates, deps]: Parameters<Page["readInstalledPasskeyKey"]>
  ) => readInstalledPasskeyKey(masterKeys, pubkeyCandidates, { ...deps, reader: installedReader }),
  recoveryLogs: recoveryLogsHolding(),
} as never

export const masterKeyOnly = (secret: Fr): AnchorTier[] => {
  const probe: CandidateProbe = async (msk) => (msk.equals(secret) ? "anchored" : "absent")
  return [{ name: "campaign", probes: [probe] }]
}

export function gateFor(route?: "this-device" | "phone" | "security-key") {
  const controller = new AbortController()
  const gate = vi.fn(async (options?: { again?: AbortSignal }) => ({
    signal: options?.again ?? controller.signal,
    reach: "unknown" as const,
    ...(route ? { route } : {}),
  }))
  return { gate, controller }
}

export const serviceOver = (ceremony: FakePasskeyCeremony) =>
  new WebAlphaAuthService({
    ...pageOver(testPage().database),
    rpId: "localhost",
    ceremony,
    posture: () => "phone",
  })

export async function freshBrowserWithPasskey(manager: "icloud" | "gpm" = "icloud") {
  const ceremony = new FakePasskeyCeremony({ route: "local", manager })
  const created = await serviceOver(ceremony).createPasskey("@alice")
  h.service = serviceOver(ceremony)
  openTestSession({ auth: h.service })
  ceremony.asserts.length = 0
  const createObsidionAccount = vi.fn(async () => account)
  const deriveAccountAddress = vi.fn(async (msk: Fr, [pubkeyHex]: readonly string[]) => ({
    toString: () =>
      msk.equals(created.secretKey) && pubkeyHex === created.pubkey ? ADDR : `0x${"bb".repeat(32)}`,
  }))
  const wallet = { deriveAccountAddress, createObsidionAccount }
  return { ceremony, created, wallet, createObsidionAccount, deriveAccountAddress }
}

const store = new Map<string, string>()
export const held = () => JSON.stringify([...store].sort())

export function signInHooks() {
  beforeEach(() => {
    accounts = recordingAccounts()
  })
  beforeEach(() => {
    vi.clearAllMocks()
    store.clear()
    h.generations = undefined
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    })
    h.readNameOf.mockResolvedValue(NAMELESS)
    h.getCode.mockResolvedValue(undefined)
    h.readAuthKeys.mockResolvedValue([])
  })
  afterEach(() => vi.unstubAllGlobals())
  afterEach(closeTestSession)
}
