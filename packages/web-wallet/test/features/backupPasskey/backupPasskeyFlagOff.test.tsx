/** Guards: with the flag off, no add shows, a funded rotation drives on, a bad record reloads. */
import React, { act } from "react"
import type { Root } from "react-dom/client"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { setIdentity } from "../../support/identity"

// Before any import evaluates the feature flags.
vi.hoisted(() => vi.stubEnv("VITE_BACKUP_PASSKEY_SETTINGS", "false"))

vi.mock("@obsidion/web-ds", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/web-ds")>()),
  GradientText: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  IconCircle: () => null,
  RowChevron: () => null,
  TopNavIconButton: ({ onClick }: { onClick: () => void }) => (
    <button aria-label="Close" onClick={onClick} />
  ),
  PrimaryGradientButton: ({
    title,
    onClick,
    testId,
  }: {
    title: string
    onClick?: () => void
    testId?: string
  }) => (
    <button onClick={onClick} data-testid={testId}>
      {title}
    </button>
  ),
  GlassCircleButton: ({
    ariaLabel,
    onClick,
    testId,
  }: {
    ariaLabel?: string
    onClick?: () => void
    testId?: string
  }) => <button aria-label={ariaLabel} onClick={onClick} data-testid={testId} />,
  StatusPill: ({ label }: { label: string }) => <span>{label}</span>,
  SettingsRow: ({ label, trailing }: { label: string; trailing?: React.ReactNode }) => (
    <div>
      <span data-label>{label}</span>
      {trailing}
    </div>
  ),
}))

const h = vi.hoisted(() => ({
  readAuthKeysCounted: vi.fn(),
  resolveOxideIdentity: vi.fn(),
  sessionKeys: vi.fn(),
  buildBackupAddDeps: vi.fn(),
  obsidionWallet: {},
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  createOxideL1Reader: () => ({ readAuthKeysCounted: h.readAuthKeysCounted }),
}))
vi.mock("../../../src/config/oxideTuple", () => ({ l1PublicClient: () => ({}) }))
const fakeAuth = () => ({ sessionKeys: h.sessionKeys })
/** The session's backup add deps, counted. */
const backupPasskeyDeps = { add: h.buildBackupAddDeps }

import { memoryBackend, WalletError } from "@obsidion/front-core"
import {
  OWNER,
  createdRecord,
  makeFlowDeps,
  paid,
  receipt,
  sent,
  signedRecord,
  testRotations,
  TWO_KEY,
  word,
  type SeededRotations,
} from "../../support/backupAdd"
import { openTestSession } from "../../support/session"
import { pageRoot } from "../../support/page"
import { rotationWork } from "../../../../wallet-features/test/flows/backupPasskey/rotationWork"
const { PasskeysModal } = await import("../../../src/ui/backupPasskey/PasskeysModal")

const ROOT_KEY = { qx: `0x${"10".repeat(32)}`, qy: `0x${"11".repeat(32)}` }
const FUNDED = () => signedRecord({ phase: "funded", ...sent() })
let root: Root
let container: HTMLDivElement
let flow: ReturnType<typeof makeFlowDeps>
let rotations: SeededRotations
/** The session's rotations Task, which drives the saved rotations whatever the flag. */
let rotation: ReturnType<typeof rotationWork>
const ends: (() => void)[] = []
const chain = () => ({
  wallet: h.obsidionWallet,
  contractService: {},
  oxideGenerations: async () => ({ kind: "generations" } as never),
  keyReads: {
    resolveOxideIdentity: h.resolveOxideIdentity,
    deriveBootstrapKey: () => ({ address: `0x${"b0".repeat(20)}` as const }),
  },
})

const flush = async (rounds = 1) => {
  for (let i = 0; i < rounds; i++) await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
}

/** A session over `rotations`, its rotations Task over the test's flow, as the session builds it. */
function open() {
  rotation = rotationWork(rotations, flow.deps, { address: TWO_KEY })
  ends.push(rotation.end)
  openTestSession({
    ...chain(),
    auth: fakeAuth(),
    backupRotations: rotations,
    backupPasskeyDeps,
    backupRotation: rotation.work,
  })
}

async function render(node: React.ReactNode) {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = pageRoot(container)
  await act(async () => root.render(node))
  await flush(3)
}

const byTestId = (id: string) => container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
const text = () => container.textContent ?? ""
/** A saved attempt's step tracker. */
const panel = () => container.querySelector('[aria-current="step"]')
const entry = () => byTestId("backup-add")
/** The modal's own key list. */
const rename = () => byTestId("passkey-rename")

beforeEach(() => {
  rotations = testRotations()
  flow = makeFlowDeps({ store: rotations })
  // The funding stays on its way, so the record stays funded while the panel watches it.
  flow.world.receipts.set(word(0x101), receipt(TxStatus.PENDING))
  open()
  localStorage.clear()
  h.resolveOxideIdentity.mockResolvedValue({
    kind: "verified",
    identity: { account: OWNER, nameHash: "0x", generations: [] },
  })
  h.readAuthKeysCounted.mockResolvedValue({
    entries: [{ key: ROOT_KEY, metadata: "0x" }],
    authKeyCount: 1,
  })
  h.sessionKeys.mockResolvedValue({
    secretKey: {},
    authProvider: {
      getPubkeys: async () => [
        Buffer.from(ROOT_KEY.qx.slice(2), "hex"),
        Buffer.from(ROOT_KEY.qy.slice(2), "hex"),
      ],
    },
  })
})

afterEach(async () => {
  for (const end of ends.splice(0)) end()
  await act(async () => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

beforeEach(() => setIdentity({ address: `0x${"12".repeat(32)}`, handle: "brave-otter-42" }))

describe("the Passkeys modal with the backup flag off", () => {
  it("offers no add on a one-key account with no saved rotation", async () => {
    await render(<PasskeysModal onClose={() => {}} />)
    expect(text()).toContain("Keys on the account")
    expect(entry()).toBeNull()
    expect(panel()).toBeNull()
    expect(h.buildBackupAddDeps).not.toHaveBeenCalled()
    expect(rotation.flow).not.toHaveBeenCalled()
  })

  it("shows a funded rotation and keeps driving it, with no new entry", async () => {
    // The session's Task drives it whatever the flag.
    await paid(flow.operations, 1)
    await rotations.put(FUNDED())
    await render(<PasskeysModal onClose={() => {}} />)
    expect(panel()).not.toBeNull()
    expect(rename()).not.toBeNull()
    expect(entry()).toBeNull()
    // One build serves the Task and the sheet.
    expect(rotation.flow).toHaveBeenCalledTimes(1)
    expect(flow.deps.node.getTxReceipt).toHaveBeenCalledWith(word(0x101))
    expect((await rotations.get(OWNER))?.phase).toBe("funded")
  })

  it("keeps today's panel when only the first passkey can approve", async () => {
    await rotations.put(createdRecord())
    vi.mocked(flow.deps.prepare).mockRejectedValueOnce(
      new WalletError("account.firstPasskeyRequired"),
    )
    await render(<PasskeysModal onClose={() => {}} />)
    await act(async () => byTestId("backup-approve")!.click())
    await flush(3)
    expect(panel()).not.toBeNull()
    expect(byTestId("backup-first-passkey-sign-out")).toBeNull()
  })

  it("offers the reload while a saved record does not read, and shows no rotation", async () => {
    const backend = memoryBackend()
    backend.entries.set(
      `acct/backupRotations/${OWNER.toLowerCase()}`,
      JSON.stringify({ ...FUNDED(), phase: "typo" }),
    )
    rotations = testRotations(backend)
    open()
    await render(<PasskeysModal onClose={() => {}} />)
    expect(panel()).toBeNull()
    expect(entry()).toBeNull()
    expect(rename()).not.toBeNull()
    expect(byTestId("backup-store-retry")).not.toBeNull()
  })
})
