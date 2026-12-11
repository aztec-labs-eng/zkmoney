/**
 * Demo driver for transfer-check (see README.md). Needs the local sandbox and a release build of the
 * Rust crate. Each round exports a check bundle, Alice pays Bob with Bob's PXE idle, the Rust CLI
 * finds the payment from the bundle alone, and Bob's PXE then syncs: its new `Transfer` events must
 * equal the CLI's output. In round 1 Alice is a stranger, so the CLI finds her through her handshake
 * announcement. In round 2 the bundle already holds her tags.
 */

import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { expect, it } from "vitest"
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import { BlockNumber, Fr } from "@aztec-labs/aztec.js/fields"
import { AppTaggingSecret, SiloedTag, computeSharedTaggingSecret } from "@aztec-labs/stdlib/logs"
import type { PreTag } from "@aztec-labs/stdlib/logs"
import type { PXE } from "@aztec-labs/pxe/server"
import { computeAddressSecret, deriveKeys } from "@aztec-labs/stdlib/keys"
import { OxideTokenContract, type Transfer as TransferEvent } from "@obsidion/contracts"
import { TokenService } from "../../packages/sdk/src/index.js"
import type { ObsidionWalletTest } from "../../packages/sdk/src/obsidion/ObsidionWalletTest.js"
import { additionalWallet } from "../../packages/sdk/test/utils/helper.js"
import { setupOxideTokenSandbox } from "../../packages/sdk/test/utils/oxide/oxideTokenSandbox.js"

const N = 20
const NODE_URL = process.env.AZTEC_NODE_URL ?? "http://localhost:8080"
const outDir = fileURLToPath(new URL("./out/", import.meta.url))
const bin = fileURLToPath(new URL("./target/release/transfer-check", import.meta.url))
const hex = (x: { toString(): string } | bigint) =>
  `0x${BigInt(x.toString()).toString(16).padStart(64, "0")}`

// ponytail: records the (secret, index) pairs Bob's own PXE derives while it syncs, so the export
// uses exactly its secrets (address-derived or handshake) without reimplementing their discovery.
type Probe = { preTag: PreTag; tag: SiloedTag }
let probes: Probe[] | undefined
const computeTag = SiloedTag.compute.bind(SiloedTag)
SiloedTag.compute = async (preTag: PreTag) => {
  const tag = await computeTag(preTag)
  probes?.push({ preTag, tag })
  return tag
}

it("finds Bob's payment without a PXE", async () => {
  const sandbox = await setupOxideTokenSandbox({ initialFundHuman: "500" })
  const { node, contractService, tokenService } = sandbox
  const alice = sandbox.accounts[0]!
  const token = tokenService.tokenAddress
  const send = async (to: BaseAccount, amount: string, memo: string) => {
    const t = await tokenService.sendToken(to.getAddress(), amount, {
      userAccount: alice,
      resolveSpendMetadata: sandbox.resolveSpendMetadata,
      resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
      memo,
    })
    return (await t.txPromise).txHash
  }

  // Bob lives in his own PXE, so Alice's PXE never syncs on his behalf.
  const bobSecret = Fr.random()
  const bobWallet: ObsidionWalletTest = await additionalWallet(
    { node, contractService },
    `pxe-transfer-check-bob-${Date.now()}`,
  )
  const manager = await bobWallet.createSchnorrAccount(
    bobSecret,
    Fr.random(),
    undefined,
    "schnorr_initializerless",
  )
  const bobComplete = await manager.getCompleteAddress()
  const bob = manager.getAccountContract().getAccount(bobComplete) as BaseAccount
  await bobWallet.setAccounts([bob])
  await TokenService.create(bobWallet, bob, token)
  const bobEvents = async () => {
    const head = await node.getBlockNumber()
    const events = await bobWallet.getPrivateEvents<TransferEvent>(
      OxideTokenContract.events.Transfer,
      {
        contractAddress: token,
        fromBlock: BlockNumber(1),
        toBlock: BlockNumber(Number(head) + 1),
        scopes: [bob.getAddress()],
      },
    )
    return events.map(({ event, metadata }) => ({
      txHash: metadata.txHash.toString(),
      blockNumber: Number(metadata.l2BlockNumber),
      from: hex(event.from),
      to: hex(event.to),
      amount: BigInt(event.amount).toString(),
      meta: (event.meta as unknown as bigint[]).map(hex),
    }))
  }

  const ivsk = (await deriveKeys(bobSecret)).masterIncomingViewingSecretKey
  const addressSecret = hex(await computeAddressSecret(await bobComplete.getPreaddress(), ivsk))
  const addressDerived = await AppTaggingSecret.computeDirectional(
    (await computeSharedTaggingSecret(bobComplete, ivsk, alice.getAddress()))!,
    token,
    bob.getAddress(),
  )

  const bobSyncedBlock = async () =>
    (await (bobWallet as unknown as { pxe: PXE }).pxe.getSyncedBlockHeader()).globalVariables
      .blockNumber

  // Export: per secret Bob's PXE scanned, the next N tags past its highest used index, plus the
  // block from which the CLI reads handshake announcements itself.
  const exportBundle = async (name: string, bobProbes: Probe[]) => {
    const used = []
    for (let i = 0; i < bobProbes.length; i += 100) {
      const tags = bobProbes.slice(i, i + 100).map((p) => p.tag) // MAX_RPC_LEN
      used.push(...(await node.getPrivateLogsByTags({ tags })))
    }
    const bySecret = new Map<string, { secret: AppTaggingSecret; highest: number }>()
    bobProbes.forEach((p, i) => {
      const key = p.preTag.extendedSecret.toString()
      const entry = bySecret.get(key) ?? { secret: p.preTag.extendedSecret, highest: -1 }
      if (used[i]!.length > 0) entry.highest = Math.max(entry.highest, p.preTag.index)
      bySecret.set(key, entry)
    })
    const known = [...bySecret.values()].filter((s) => s.highest >= 0)
    const tags = []
    for (const { secret, highest } of known) {
      const source = secret.secret.equals(addressDerived.secret) ? "address-derived" : "handshake"
      console.log(`secret ${secret.kind} ${source}: highest used index ${highest}`)
      for (let index = highest + 1; index <= highest + N; index++) {
        const tag = await SiloedTag.compute({ extendedSecret: secret, index })
        tags.push({ tag: tag.toString(), index, kind: secret.kind, source })
      }
    }
    const bundle = {
      nodeUrl: NODE_URL,
      tokenAddress: token.toString(),
      recipient: bob.getAddress().toString(),
      addressSecret,
      transferEventSelector: OxideTokenContract.events.Transfer.eventSelector.toString(),
      // Announcements up to the PXE's synced block are already in `tags`.
      handshakesFromBlock: Number(await bobSyncedBlock()) + 1,
      window: N,
      tags,
    }
    const path = `${outDir}/${name}.json`
    writeFileSync(path, JSON.stringify(bundle, null, 2))
    console.log(`${name}: ${known.length} secret(s), ${tags.length} tags`)
    return path
  }

  // The Rust CLI, from the bundle alone.
  const check = (bundlePath: string, round: string) => {
    const started = performance.now()
    const stdout = execFileSync(bin, [bundlePath, "--confirm"], { encoding: "utf8" })
    console.log(`${round}: transfer-check wall time ${(performance.now() - started).toFixed(1)} ms`)
    writeFileSync(`${outDir}/${round}-rust.json`, stdout)
    return (JSON.parse(stdout) as Record<string, unknown>[]).map(
      ({ tagIndex: _, tagSource: __, confirmedBlock, ...e }) => {
        expect(confirmedBlock).toBe(e.blockNumber)
        return e
      },
    )
  }

  // Bob's PXE reads a few blocks behind the tip, so poll until it sees the payment.
  const bobEventsWith = async (txHash: string) => {
    for (let tries = 0; tries < 45; tries++) {
      const events = await bobEvents()
      if (events.some((e) => e.txHash === txHash)) return events
      await new Promise((r) => setTimeout(r, 2000))
    }
    throw new Error(`Bob's PXE never saw ${txHash}`)
  }

  mkdirSync(outDir, { recursive: true })

  // Round 1: Alice is a stranger. Bob's bundle has no tags for her.
  const bundle1 = await exportBundle("bundle-round1", [])
  const tx1 = await send(bob, "25", "first")
  const found1 = check(bundle1, "round1")
  probes = []
  const seen1 = await bobEventsWith(tx1.toString())
  const bobProbes = probes.filter((p) => p.preTag.extendedSecret.app.equals(token))
  probes = undefined
  expect(seen1.map((e) => e.txHash)).toEqual([tx1])
  expect(found1).toEqual(seen1)
  console.log("MATCH round 1: a stranger's first payment, found through its handshake")

  // Round 2: Bob's PXE knows Alice now, so the bundle holds her next tags.
  const bundle2 = await exportBundle("bundle-round2", bobProbes)
  const tx2 = await send(bob, "7", "second payment")
  const found2 = check(bundle2, "round2")
  const seen2 = (await bobEventsWith(tx2.toString())).filter((e) => e.txHash !== tx1.toString())
  expect(seen2.map((e) => e.txHash)).toEqual([tx2])
  expect(found2).toEqual(seen2)
  console.log("MATCH round 2: a known sender's payment, found through the bundle's tags")
})
