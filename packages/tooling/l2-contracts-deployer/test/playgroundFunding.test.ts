import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { DeployReporter } from "@aztec-labs/aztec/deploy"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { fundClaimFpc, type Journal, type JournalStore } from "../src/playgroundFunding/funding.js"
import { activeTarget, sharedAssignments } from "../src/playgroundFunding/targets.js"

const hex = (value: number, bytes = 32) => `0x${value.toString(16).padStart(bytes * 2, "0")}`
const scope = "plyg-beta"
const portal = hex(2, 20)
const recipient = hex(31)
const salt = hex(32)
const bucket = "test-catalog"
const rollup = "123"
const now = 2_000_000_000_000
const amount = 10_000n * 10n ** 18n
const txHash = hex(40)
const sha256 = (data: string) => createHash("sha256").update(data).digest("hex")
const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { force: true, recursive: true })
})

function files() {
  const dir = mkdtempSync(join(tmpdir(), "playground-funding-test-"))
  directories.push(dir)
  return dir
}

function fixture() {
  const bytes = JSON.stringify({
    schemaVersion: "5",
    deployments: [
      {
        deploymentId: `dep-${scope}`,
        deploymentType: "oxide-app",
        label: "v6.0.1",
        rollupVersion: rollup,
        chainId: "11155111",
        withdrawalProtocol: "l1-operation",
        operationExecutor: hex(7, 20),
        plainWithdrawalExecutor: hex(8, 20),
        proverSubsidy: hex(9, 20),
        l2Broadcaster: hex(10),
        enclaveUrl: "https://enclave.example",
        bridges: [
          {
            key: "dai",
            portal,
            token: hex(11, 20),
            underlying: hex(12, 20),
            l2Token: hex(13),
            fpcFunder: hex(14, 20),
            fpcBeneficiary: recipient,
            fpcBeneficiarySalt: salt,
          },
        ],
        fees: { fpcBeneficiary: recipient },
      },
    ],
  })
  const key = `manifest/v6/${scope}/revisions/${sha256(bytes)}.json`
  const url = `https://cdn.plyg.zk.money/${key}`
  const appUrl = `https://cdn.beta.plyg.zk.money/manifest/v6/${scope}/apps/revisions/${sha256(
    bytes,
  )}.json`
  const candidate = JSON.stringify({
    version: 1,
    scope,
    deploymentId: `dep-${scope}`,
    catalogBucket: bucket,
    channel: { bucket, key, sha256: sha256(bytes), url },
    wallet: { portal, manifestUrl: appUrl, sha256: sha256(bytes) },
  })
  const hash = sha256(candidate)
  const assignment = {
    mode: "shared" as const,
    rollup,
    candidateRef: {
      path: `playgrounds/${scope}/publication/candidates/${hash}.json`,
      sha256: hash,
    },
  }
  const catalog = {
    version: 1,
    anchors: { [rollup]: hex(1, 20) },
    assignments: { [scope]: assignment },
  }
  const profile = {
    profileId: `${scope}-v6`,
    network: "testnet",
    shared: { l1ChainId: 11155111, rollupVersion: rollup },
    current: "1.0.0",
    versions: {
      "1.0.0": {
        schemaVersion: "1",
        nodeUrl: "https://node.example/",
        oxide: { portal, manifestUrl: appUrl },
        contracts: {
          claimFpc: { address: recipient, classId: hex(33) },
          passwordFPC: { address: hex(34), classId: hex(35) },
          adminAccount: { address: hex(36) },
        },
      },
    },
  }
  return {
    scope,
    bucket,
    assignment,
    profile,
    catalog,
    url,
    readCandidate: () => Buffer.from(candidate),
    fetch: async (input: RequestInfo | URL) =>
      new Response(input === url || input === appUrl ? bytes : null, {
        status: input === url || input === appUrl ? 200 : 404,
      }),
  }
}

function state() {
  let snapshot: { value: Journal; etag: string } | undefined
  let sequence = 0
  const store: JournalStore = {
    read: () => snapshot,
    write: (value, etag) => {
      if (etag !== snapshot?.etag) throw new Error("concurrent journal update")
      snapshot = { value: structuredClone(value), etag: String(++sequence) }
      return snapshot.etag
    },
  }
  return store
}

const event = (reused = false, value = amount) => ({
  recipient: { toString: () => recipient } as AztecAddress,
  reused,
  amount: value,
})
const receipt = (reporter: DeployReporter, status = "checkpointed") =>
  reporter.onUnitSettled?.(
    { kind: "fund", label: "claim", account: event().recipient },
    { txHash: TxHash.fromString(txHash), durationMs: 1, status },
  )

const pending = (identity = scope, claimAmount = String(amount)) =>
  ({
    version: 1,
    status: "pending",
    identity,
    attempts: 1,
    startedAt: now,
    claim: { claimAmount, claimSecret: hex(41), messageLeafIndex: "8" },
  } as const)

it("confirms the checkpointed bounded claim for an active non-anchor shared playground", async () => {
  const data = fixture()
  expect(sharedAssignments(data.catalog)).toEqual([[scope, data.assignment]])
  const target = (await activeTarget(data))!
  expect(target).toMatchObject({ recipient, salt, portal, rollup })
  const store = state()
  store.write(pending(target.identity))
  const stateDir = files()
  const options = {
    ...target,
    store,
    stateDir,
    now: () => now,
    allowRecovery: true,
    balance: async () => 0n,
    run: async (reporter: DeployReporter) => {
      expect(JSON.parse(readFileSync(join(stateDir, "state.json"), "utf8")).pendingClaims).toEqual({
        [`fund:${recipient}`]: pending().claim,
      })
      expect(store.read()?.value).toMatchObject({ status: "running", attempts: 2 })
      reporter.onBridge?.(event(true))
      receipt(reporter, "proposed")
    },
    waitForCheckpoint: async (hash: string) => {
      expect(hash).toBe(txHash)
      expect(store.read()?.value).toMatchObject({ status: "running", txHash })
    },
  }
  expect(await fundClaimFpc(options)).toBe("resumed")
  expect(store.read()?.value).toMatchObject({ status: "complete", txHash })
  expect(await fundClaimFpc(options)).toBe("already-complete")
})

it.each([
  "removed",
  "dedicated",
  "in-flight",
  "candidate",
  "expired",
  "wrong chain",
  "wrong rollup",
  "wrong portal",
])("does not authorize a %s assignment/profile", async (status) => {
  const data = fixture()
  switch (status) {
    case "removed":
      expect(sharedAssignments({ ...data.catalog, assignments: {} })).toEqual([])
      return
    case "dedicated":
      const assignment = { ...data.assignment, mode: "dedicated" as const }
      expect(sharedAssignments({ ...data.catalog, assignments: { [scope]: assignment } })).toEqual(
        [],
      )
      expect(await activeTarget({ ...data, assignment })).toBeUndefined()
      return
    case "in-flight":
      expect(() => sharedAssignments({ ...data.catalog, inFlight: {} })).toThrow(/in flight/)
      return
    case "candidate":
      expect(await activeTarget({ ...data, profile: undefined })).toBeUndefined()
      data.profile.versions["1.0.0"].oxide.manifestUrl += "?candidate"
      break
    case "expired":
      expect(
        await activeTarget({
          ...data,
          profile: { ...data.profile, expiresAt: "2000-01-01T00:00:00Z" },
        }),
      ).toBeUndefined()
      return
    case "wrong chain":
      data.profile.shared.l1ChainId = 1
      break
    case "wrong rollup":
      data.profile.shared.rollupVersion = "456"
      break
    case "wrong portal":
      data.profile.versions["1.0.0"].oxide.portal = hex(4, 20)
      break
  }
  expect(await activeTarget(data)).toBeUndefined()
})

it("rejects a wallet ClaimFPC or immutable app bytes that differ from the assigned revision", async () => {
  const data = fixture()
  data.profile.versions["1.0.0"].contracts.claimFpc.address = hex(90)
  await expect(activeTarget(data)).rejects.toThrow(/different ClaimFPCs/)
  await expect(
    activeTarget({
      ...data,
      fetch: async (input) =>
        input === data.url ? data.fetch(input) : new Response("different revision"),
    }),
  ).rejects.toThrow(/does not match the assigned revision/)
})

function recovery(store = state()) {
  return {
    recipient,
    identity: scope,
    stateDir: files(),
    store,
    now: () => now,
    balance: async () => 0n,
    allowRecovery: true,
    run: async () => {
      throw new Error("Must not submit a claim")
    },
    waitForCheckpoint: async () => {
      throw new Error("Must not wait on a receipt")
    },
  }
}

it("rejects an over-cap recovery and refuses to recover above the balance threshold", async () => {
  const store = state()
  store.write(pending(scope, String(amount + 1n)))
  await expect(fundClaimFpc(recovery(store))).rejects.toThrow(/over-limit/)
  store.write(pending(), store.read()?.etag)
  await expect(
    fundClaimFpc({
      ...recovery(store),
      balance: async () => 100n * 10n ** 18n,
    }),
  ).rejects.toThrow(/balance recovered with a claim pending/)
})

it("refuses scheduled recovery, a mismatched revision, and a new deposit during recovery", async () => {
  const store = state()
  store.write(pending())
  const options = recovery(store)
  expect(await fundClaimFpc({ ...options, allowRecovery: false })).toBe("recovery-required")
  await expect(fundClaimFpc({ ...options, identity: "another revision" })).rejects.toThrow(
    /another target/,
  )
  await expect(
    fundClaimFpc({ ...options, run: async (reporter) => reporter.onBridge?.(event()) }),
  ).rejects.toThrow(/Only the saved ClaimFPC claim/)
  expect(store.read()?.value).toMatchObject({ status: "running", attempts: 2 })
  await expect(fundClaimFpc(options)).rejects.toThrow(/unresolved attempt/)
})

it("stops retrying after the bounded number of claim attempts", async () => {
  const store = state()
  store.write({ ...pending(), attempts: 3 })
  await expect(fundClaimFpc(recovery(store))).rejects.toThrow(/exhausted its attempts/)
})

it("keeps the pre-send guard on an ambiguous interruption and rejects a stale lease", async () => {
  const store = state()
  store.write(pending())
  const stale = store.read()
  await expect(
    fundClaimFpc({
      ...recovery(store),
      run: async (reporter) => {
        reporter.onBridge?.(event(true))
        await expect(fundClaimFpc(recovery(store))).rejects.toThrow(/unresolved attempt/)
        throw new Error("uncertain submission")
      },
    }),
  ).rejects.toThrow("uncertain submission")
  expect(store.read()?.value).toMatchObject({ status: "running" })
  await expect(fundClaimFpc(recovery({ ...store, read: () => stale }))).rejects.toThrow(
    /concurrent journal update/,
  )
})

it("does not offer a new deposit with a low balance and no claim", async () => {
  const store = state()
  await expect(fundClaimFpc(recovery(store))).resolves.toBe("new-deposits-blocked")
  expect(store.read()).toBeUndefined()
})

it("retains the proposed hash on timeout and only polls that hash on a manual rerun", async () => {
  const store = state()
  store.write({ ...pending(), attempts: 2 })
  await expect(
    fundClaimFpc({
      ...recovery(store),
      run: async (reporter) => {
        reporter.onBridge?.(event(true))
        receipt(reporter, "proposed")
      },
      waitForCheckpoint: async () => {
        throw new Error("receipt wait timed out")
      },
    }),
  ).rejects.toThrow(/receipt wait timed out/)
  expect(store.read()?.value).toMatchObject({ status: "running", attempts: 3, txHash })
  expect(await fundClaimFpc({ ...recovery(store), allowRecovery: false })).toBe("recovery-required")
  await expect(
    fundClaimFpc({ ...recovery(store), identity: "different revision" }),
  ).rejects.toThrow(/unresolved attempt/)
  await expect(
    fundClaimFpc({
      ...recovery(store),
      waitForCheckpoint: async (hash) => {
        expect(hash).toBe(txHash)
      },
    }),
  ).resolves.toBe("confirmed")
  expect(store.read()?.value).toMatchObject({ status: "complete", attempts: 3, txHash })
})
