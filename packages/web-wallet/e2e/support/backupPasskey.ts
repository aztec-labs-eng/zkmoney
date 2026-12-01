/**
 * The backup-passkey add as Settings runs it, and the reads that show where it left the account:
 * the rotation record as it moves, the account's master key from its sign-up passkey, and a Node
 * PXE that reads both accounts' notes the way the wallet does.
 */
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join, relative, resolve } from "node:path"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import {
  fetchConfigProfile,
  resolveVersion,
  toContractServiceConfig,
} from "@obsidion/config-client"
import { e2eBuildEnv } from "@obsidion/e2e-harness/build-env"
import { DEFAULT_CONTRACTS, Network } from "@obsidion/core/constants"
import { loadOxideDeployment } from "@obsidion/core/oxide"
import type { BackupRotationRecord } from "@obsidion/front-core/headless"
import { prfSalts } from "@obsidion/passkey-web"
import {
  ContractService,
  NodeContractServiceStorage,
  TokenService,
  WebAuthnAlphaAuthProvider,
  deriveMskFromPrfOutput,
  hasClaimFpcSubscription,
  loadClaimFpcPolicy,
  normalizePubkeyHex,
  readOxideTokenImmutables,
  registerSponsorFpc,
  type ContractServiceFactory,
  type ObsidionAccount,
} from "@obsidion/sdk"
import { ObsidionWalletTest } from "@obsidion/sdk/test"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import { createPublicClient, http, type Address } from "viem"
import { foundry } from "viem/chains"
import { expect, type Page } from "@playwright/test"
import { FLOW_TIMEOUT, waitForWalletHook } from "./browser"
import { mineBlocks } from "./chain"
import { L1_RPC } from "./l1"
import { navigateTo } from "./wallet"

/** The profile the e2e build's page runs on. */
const profileUrl = () => process.env.E2E_PROFILE_URL ?? e2eBuildEnv.VITE_CONFIG_PROFILE_URL
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"])
/** The ClaimFPC rail the wallet's sponsored sends ride (web-wallet `RAIL_REGISTERED`). */
const RAIL_REGISTERED = "registered"

/**
 * `addBackup` from `e2e/onboarding/backup-recovery.spec.ts`, which is local to that spec:
 * press through the add, each step's own button as it shows, until the sheet says the account is
 * protected. Mines while it waits, since the sweep and the fund move land in mined blocks. `tick`
 * runs on every pass and once more before Done, to watch the rotation record.
 */
export async function addBackup(page: Page, tick: () => Promise<void>): Promise<void> {
  await navigateTo(page, "Settings")
  await page.getByRole("button", { name: /^Passkeys/ }).click()
  const sheet = page.getByRole("dialog", { name: "Passkeys" })
  await sheet.getByTestId("backup-start").click()
  const protectedTitle = page.getByRole("heading", { name: "Your account is protected" })
  // The sheet is a modal: only its own buttons can be pressed while it is open.
  const steps = [
    sheet.getByRole("button", { name: "Choose where to save it" }),
    sheet.getByRole("button", { name: "Continue", exact: true }),
    sheet.getByTestId("backup-add"),
    sheet.getByRole("button", { name: /^Approve adding / }),
    sheet.getByRole("button", { name: /^Approve and pay / }),
    sheet.getByRole("button", { name: "Finish with sign-up passkey" }),
    sheet.getByRole("button", { name: "Check again" }),
  ]
  const deadline = Date.now() + FLOW_TIMEOUT
  while (!(await protectedTitle.isVisible())) {
    if (Date.now() > deadline) throw new Error("the backup add did not finish")
    const error = page.getByTestId("backup-error")
    if (await error.isVisible()) throw new Error(`backup add failed: ${await error.innerText()}`)
    for (const step of steps) {
      const button = step.first()
      if ((await button.isVisible()) && (await button.isEnabled())) {
        await button.click()
        break
      }
    }
    await tick()
    await mineBlocks(1)
    await page.waitForTimeout(2_000)
  }
  await tick()
  await sheet.getByRole("button", { name: "Done", exact: true }).click()
  // Done returns to the sheet's key list, which now names the backup.
  await expect(sheet.getByText("Backup passkey", { exact: true })).toBeVisible()
  await sheet.getByRole("button", { name: "Close" }).click()
  await expect(sheet).toBeHidden()
}

/**
 * Refuses any stack but the local sandbox: the flow derives the account's master key and may write
 * it out, which on a shared network would be a real key.
 */
export async function assertLocalSandbox(baseURL: string | undefined): Promise<void> {
  const profile = await fetchConfigProfile(profileUrl())
  const l1ChainId = await createPublicClient({ transport: http(L1_RPC) }).getChainId()
  const pageHost = baseURL ? new URL(baseURL).hostname : undefined
  if (
    profile.network !== "sandbox" ||
    profile.shared.l1ChainId !== foundry.id ||
    l1ChainId !== foundry.id ||
    !pageHost ||
    !LOOPBACK.has(pageHost)
  )
    throw new Error(
      `the backup add QA flow runs only on the local sandbox, not network ${profile.network}, L1 chain ${l1ChainId}, page ${baseURL}`,
    )
}

/** Where the rotated-account file may go: outside the repository, or a path git ignores. */
export function rotatedAccountPath(out: string): string {
  const path = resolve(out)
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim()
  const inRepo = relative(root, path)
  if (inRepo.startsWith("..") || isAbsolute(inRepo)) return path
  try {
    execFileSync("git", ["check-ignore", "-q", path], { cwd: root })
  } catch {
    throw new Error(
      `${path} is in the repository and not git-ignored; write the rotated account outside it`,
    )
  }
  return path
}

/** The rotation records in any account namespace: the re-root moves the session to a new one. */
export async function rotationRecords(page: Page): Promise<BackupRotationRecord[]> {
  await waitForWalletHook(page)
  return page.evaluate(async () => {
    const store = window.__zkmWalletStorage!
    await store.ready
    const keys = (await store.keys()).filter((key) => key.includes(".acct/backupRotations/"))
    const rows = await Promise.all(keys.map((key) => store.read(key)))
    return rows.flatMap((row) => (row ? [JSON.parse(row) as BackupRotationRecord] : []))
  })
}

/** A phase the record entered: when, from the add's start, and the hashes it held by its end. */
export interface PhaseStep {
  phase: string
  atMs: number
  hashes: Record<string, string | number>
}

/** The hashes a record names: its L2 broadcast and sends, and the block of the L1 sweep. */
function recordHashes(record: BackupRotationRecord): Record<string, string | number> {
  const hashes: Record<string, string | number> = {}
  if (record.publish?.txHash) hashes.publish = record.publish.txHash
  record.fundings.forEach((f, i) => {
    if (f.txHash) hashes[`funding${i}`] = f.txHash
  })
  if (record.sweep) {
    hashes.sweepBlock = record.sweep.blockHash
    if (record.sweep.blockNumber !== undefined) hashes.sweepBlockNumber = record.sweep.blockNumber
  }
  if (record.reroot?.batch) hashes.reroot = record.reroot.batch
  record.refunds?.links.forEach((l, i) => {
    if (l.txHash) hashes[`refund${i}`] = l.txHash
  })
  record.move?.runs.forEach((run, r) =>
    run.chunks.forEach((c, i) => {
      if (c.txHash) hashes[`move${r}.${i}`] = c.txHash
    }),
  )
  return hashes
}

/** Watches the page's rotation record, keeping each phase it enters. */
export function phaseWatch(page: Page, startedMs: number) {
  const steps: PhaseStep[] = []
  let last: BackupRotationRecord | undefined
  return {
    steps,
    last: () => last,
    tick: async () => {
      const [record] = await rotationRecords(page)
      if (!record) return
      last = record
      const hashes = recordHashes(record)
      const step = steps.at(-1)
      if (step?.phase === record.phase) step.hashes = hashes
      else steps.push({ phase: record.phase, atMs: Date.now() - startedMs, hashes })
    },
  }
}

/**
 * The account's master key: the sign-up passkey's PRF under the wallet's own salts, in the slot its
 * record names, as the wallet derives it at sign-in.
 */
export async function signUpMasterKey(
  page: Page,
  credentialId: string,
  rpId: string,
  slot: "first" | "second",
) {
  const { prfFirstSalt, prfSecondSalt } = await prfSalts()
  const outputs = await page.evaluate(
    async ({ id, rpId, first, second }) => {
      const b64 = id.replace(/-/g, "+").replace(/_/g, "/")
      const raw = Uint8Array.from(atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, "=")), (c) =>
        c.charCodeAt(0),
      )
      const credential = (await navigator.credentials.get({
        publicKey: {
          challenge: crypto.getRandomValues(new Uint8Array(32)),
          rpId,
          allowCredentials: [{ type: "public-key", id: raw }],
          userVerification: "required",
          extensions: {
            prf: { eval: { first: new Uint8Array(first), second: new Uint8Array(second) } },
          },
        },
      })) as PublicKeyCredential
      const results = credential.getClientExtensionResults().prf?.results
      const bytes = (b: BufferSource | undefined) =>
        b && Array.from(new Uint8Array(b instanceof ArrayBuffer ? b : b.buffer))
      return { first: bytes(results?.first), second: bytes(results?.second) }
    },
    { id: credentialId, rpId, first: [...prfFirstSalt], second: [...prfSecondSalt] },
  )
  const output = outputs[slot]
  if (!output) throw new Error(`the sign-up passkey gave no PRF output in its ${slot} slot`)
  return deriveMskFromPrfOutput(new Uint8Array(output))
}

/** The signer of an account bound to `set` that reads with `passkey` and signs nothing. */
const readOnly = (passkey: string, set: readonly string[]) => {
  const bytes = Buffer.from(normalizePubkeyHex(passkey), "hex")
  return new WebAuthnAlphaAuthProvider(
    bytes.subarray(0, 32),
    bytes.subarray(32, 64),
    () => Promise.reject(new Error("this reader signs nothing")),
    set,
  )
}

/** The sdk's Node test wallet, re-pointed at the production WebAuthn account class the wallet runs. */
class ProductionAccountWallet extends ObsidionWalletTest {
  protected override getAccountContractName() {
    return DEFAULT_CONTRACTS.obsidionAccountAlpha
  }
}

/**
 * Both accounts of one master key on a fresh Node PXE over the sandbox: the one-key account of the
 * sign-up passkey and the account of the whole set. Reads each one's ClaimFPC subscription on the
 * `registered` rail the way the wallet's `holdsSubscription` does, and its Main balance.
 */
export async function openRotatedAccounts(
  secretKey: Awaited<ReturnType<typeof signUpMasterKey>>,
  signUp: string,
  set: readonly string[],
) {
  const profile = await fetchConfigProfile(profileUrl())
  const { version } = resolveVersion(profile)
  const { pinned } = await loadOxideDeployment({
    manifestUrl: version.oxide.manifestUrl,
    portal: version.oxide.portal,
    network: Network.SANDBOX,
  })
  const l1 = createPublicClient({ chain: foundry, transport: http(L1_RPC) })
  TokenService.setImmutablesSource(() =>
    readOxideTokenImmutables(
      new OxidePortalContract(
        l1 as unknown as ConstructorParameters<typeof OxidePortalContract>[0],
        pinned.portal as Address,
      ),
    ),
  )
  const dataDirectory = mkdtempSync(join(tmpdir(), "pxe-backup-add-"))
  const node = createAztecNodeClient(version.nodeUrl)
  const contractService: ContractServiceFactory = (node, pxe) =>
    new ContractService(
      new NodeContractServiceStorage(Network.SANDBOX),
      node,
      pxe,
      Network.SANDBOX,
      {
        source: "profile",
        config: toContractServiceConfig(profile),
        oxideEnvProfile: version.oxide,
      },
    )
  // `create` builds its own class, so only its PXE is taken.
  const { pxe, networkId } = await ObsidionWalletTest.create(node, { dataDirectory })
  const wallet = new ProductionAccountWallet(pxe, node, networkId, { contractService })
  const oneKey = await wallet.createObsidionAccount(secretKey, readOnly(signUp, [signUp]))
  const twoKey = await wallet.createObsidionAccount(secretKey, readOnly(signUp, set))
  // The move's transfers are tagged with the one-key account as their sender.
  await wallet.registerSender(oneKey.getAddress())
  const { rail, fpcAddress } = await loadClaimFpcPolicy(wallet.contractService, RAIL_REGISTERED)
  if (!fpcAddress) throw new Error("the sandbox profile names no ClaimFPC")
  const fpcArtifact = await registerSponsorFpc(wallet, {
    fpcAddress,
    fpcArtifact: await wallet.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.claimFpc,
      fpcAddress,
    ),
    railId: rail.railId,
    gate: rail.gate,
    policy: rail.policy,
  })
  const main = AztecAddress.fromStringUnsafe(pinned.l2Token)
  return {
    oneKey,
    twoKey,
    subscribed: (account: ObsidionAccount) =>
      hasClaimFpcSubscription(wallet, fpcAddress, fpcArtifact, account.getAddress(), rail.railId),
    balance: async (account: ObsidionAccount) =>
      (await TokenService.create(wallet, account, main)).getBalance(account),
    close: async () => {
      await wallet.stop()
      TokenService.setImmutablesSource(undefined)
      rmSync(dataDirectory, { recursive: true, force: true })
    },
  }
}
