import { afterEach, beforeEach, expect, vi } from "vitest"
import {
  createClock,
  createXmtpInbox,
  deriveBootstrapKey,
  memoryBackend,
  openDatabase,
  type FieldLike,
  type XmtpInbox,
} from "@obsidion/front-core"
import { Fr } from "@aztec-labs/aztec.js/fields"

export const build = vi.fn()
export const create = vi.fn()
export const createBackend = vi.fn()
export const deleteFile = vi.fn()
export const fetchInboxStates = vi.fn()
export const fetchKeyPackageStatuses = vi.fn()
export const getInboxIdForIdentifier = vi.fn()
export const opfsClose = vi.fn()
export const opfsInit = vi.fn()
export const revokeInstallations = vi.fn()
export const constructed: { close: () => void }[] = []

function FakeClient(options: { dbPath?: string | null }) {
  const client = {
    close: vi.fn(),
    async init(identifier: unknown) {
      const reader = options.dbPath === null
      Object.assign(client, reader ? { fetchKeyPackageStatuses } : await build(identifier, options))
    },
  }
  constructed.push(client)
  return client
}

function FakeOpfs() {
  return { init: opfsInit, deleteFile, close: opfsClose }
}

export const sdkModule = {
  Client: Object.assign(FakeClient, { create, fetchInboxStates, revokeInstallations }),
  createBackend,
  getInboxIdForIdentifier,
  ConsentState: { Allowed: 0, Denied: 1, Unknown: 2 },
  IdentifierKind: { Ethereum: 0 },
  LogLevel: { Off: "off" },
  SortDirection: { Ascending: 0 },
  Opfs: FakeOpfs,
}

export const MSK = new Fr(0x1d2e6d495f21b28eb37e21e0dbbbd45dc18ed2eb2785be076d1c1d18c9c0efbbn)
export const MSK_B = new Fr(2n)
export const BOOTSTRAP_ADDRESS = deriveBootstrapKey(MSK).address
export const BACKEND = { kind: "backend" }
export const INBOX_ID = "inbox-full"

export const CAP_ERROR = new Error(
  "Cannot register a new installation because the InboxID 81e13de9204a0 has already registered 10/10 installations. Please revoke existing installations first.",
)

export function memoryInbox(legacy: Record<string, string> = {}): XmtpInbox {
  return createXmtpInbox({ db: openDatabase(memoryBackend(new Map(Object.entries(legacy)))) })
}

export async function builtInbox(inboxId: string): Promise<XmtpInbox> {
  const inbox = memoryInbox()
  await inbox.markBuilt(BOOTSTRAP_ADDRESS, inboxId)
  return inbox
}

export const stamped = async (inbox: XmtpInbox) => (await inbox.revokedAtMs(INBOX_ID)) !== undefined

const OWN_INSTALLATION = "inst-own"

interface FakeClientOptions {
  inboxId?: string
  registered?: boolean
  listed?: boolean
  fetchInboxState?: () => Promise<unknown>
  register?: () => Promise<void>
  close?: () => void
}

export function fakeClient(overrides: FakeClientOptions = {}) {
  const inboxId = "inboxId" in overrides ? overrides.inboxId : "inbox-fresh"
  const listed = overrides.listed ?? true
  return {
    inboxId,
    installationId: OWN_INSTALLATION,
    isRegistered: vi.fn(async () => overrides.registered ?? true),
    preferences: {
      fetchInboxState: vi.fn(
        overrides.fetchInboxState ??
          (async () => ({
            inboxId,
            installations: [{ id: listed ? OWN_INSTALLATION : "inst-other" }],
          })),
      ),
    },
    register: vi.fn(overrides.register ?? (async () => {})),
    close: vi.fn(overrides.close ?? (() => {})),
  }
}

export function installations(count: number, idle = 0) {
  return Array.from({ length: count }, (_, i) => ({
    id: `inst-${i}`,
    bytes: Uint8Array.of(i),
    clientTimestampNs: BigInt(100 + i) * 1_000_000_000n,
    lastActive: (i === idle ? 500n : 1_000n + BigInt(i)) as bigint | undefined,
  }))
}

export function keyPackagesOf(list: ReturnType<typeof installations>) {
  const statuses = new Map()
  for (const { id, lastActive } of list) {
    if (lastActive !== undefined)
      statuses.set(id, { lifetime: { notBefore: lastActive, notAfter: lastActive + 7_257_600n } })
  }
  return statuses
}

export function inboxWith(list: ReturnType<typeof installations>) {
  getInboxIdForIdentifier.mockResolvedValue(INBOX_ID)
  fetchInboxStates.mockResolvedValue([{ inboxId: INBOX_ID, installations: list }])
  fetchKeyPackageStatuses.mockResolvedValue(keyPackagesOf(list))
}

export const pageNow = () => Date.now() - 60 * 60_000
const clock = { now: pageNow, seconds: createClock(1_000, pageNow) }

export async function createWith(inbox: XmtpInbox, msk: FieldLike = MSK, signal?: AbortSignal) {
  const { WebXmtpClient } = await import("../../src/platform/xmtp/WebXmtpClient")
  return WebXmtpClient.create({
    msk,
    dbEncryptionKey: new Uint8Array(32),
    env: "local",
    inbox,
    clock,
    signal,
  })
}

export async function createThroughBackoff(inbox: XmtpInbox, signal?: AbortSignal) {
  vi.useFakeTimers()
  try {
    const pending = createWith(inbox, MSK, signal)
    pending.catch(() => {})
    await vi.runAllTimersAsync()
    return await pending
  } finally {
    vi.useRealTimers()
  }
}

export function expectNoCapCheck() {
  expect(createBackend).not.toHaveBeenCalled()
  expect(fetchInboxStates).not.toHaveBeenCalled()
  expect(revokeInstallations).not.toHaveBeenCalled()
}

export function useFakeSdk() {
  beforeEach(() => {
    resetSdk()
    vi.spyOn(console, "warn").mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })
}

function resetSdk() {
  for (const mock of [
    build,
    create,
    createBackend,
    deleteFile,
    fetchInboxStates,
    fetchKeyPackageStatuses,
    getInboxIdForIdentifier,
    opfsClose,
    opfsInit,
    revokeInstallations,
  ]) {
    mock.mockReset()
  }
  constructed.length = 0
  createBackend.mockResolvedValue(BACKEND)
  getInboxIdForIdentifier.mockResolvedValue(undefined)
  fetchInboxStates.mockResolvedValue([])
  fetchKeyPackageStatuses.mockResolvedValue(new Map())
  opfsInit.mockResolvedValue(undefined)
  deleteFile.mockResolvedValue(true)
  revokeInstallations.mockResolvedValue(undefined)
}
