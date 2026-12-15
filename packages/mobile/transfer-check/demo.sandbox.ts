/**
 * Demo driver for transfer-check (see README.md). Needs the local sandbox and a release build of the
 * Rust crate. Each round exports a check bundle, Alice pays Bob with Bob's PXE idle, the Rust CLI
 * finds the payment from the bundle alone, and Bob's PXE then syncs: its new `Transfer` events must
 * equal the CLI's output. In round 1 Alice is a stranger, so the CLI finds her through her handshake
 * announcement. In round 2 the bundle already holds her tags. Round 3 checks deposits and a
 * withdrawal: Alice announces a SIPA to Bob as a resolver would, two SIPA sweeps reach the portal,
 * and Alice withdraws to L1. The CLI's reads must match Bob's PXE and the sdk's L1 readers.
 */

import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { expect, it } from "vitest"
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { BlockNumber, Fr } from "@aztec-labs/aztec.js/fields"
import { isL1ToL2MessageReady } from "@aztec-labs/aztec.js/messaging"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { getAddress, type Hex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { AppTaggingSecret, SiloedTag, computeSharedTaggingSecret } from "@aztec-labs/stdlib/logs"
import type { PreTag } from "@aztec-labs/stdlib/logs"
import type { PXE } from "@aztec-labs/pxe/server"
import { computeAddressSecret, deriveKeys } from "@aztec-labs/stdlib/keys"
import { OxideTokenContract, type Transfer as TransferEvent } from "@obsidion/contracts"
import {
  buildWithdrawFinalizationCall,
  fetchSipaEvents,
  fetchWithdrawalIds,
  L1WithdrawalFinalizationReader,
  TokenService,
  WithdrawFinalizationError,
} from "../../packages/sdk/src/index.js"
import { computeStealthRecipientHash } from "../../packages/sdk/src/oxide/token/contentHash.js"
import { sendEmptyTx } from "../../packages/sdk/src/utils/helper.js"
import type { ObsidionWalletTest } from "../../packages/sdk/src/obsidion/ObsidionWalletTest.js"
import { additionalWallet } from "../../packages/sdk/test/utils/helper.js"
import {
  l1PortalDeposit,
  setupOxideTokenSandbox,
} from "../../packages/sdk/test/utils/oxide/oxideTokenSandbox.js"

const N = 20
const NODE_URL = process.env.AZTEC_NODE_URL ?? "http://localhost:8080"
const L1_URL = process.env.SANDBOX_L1_RPC_URL ?? "http://localhost:8545"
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
  const { publicClient } = sandbox.oxideStack
  const portal = sandbox.oxideStack.l1Deployment.tokenPortal
  const exportBundle = async (name: string, bobProbes: Probe[], extra: object = {}) => {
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
      sipaEventSelector: OxideTokenContract.events.SIPA.eventSelector.toString(),
      // The PXE has seen every log up to its synced block.
      fromBlock: Number(await bobSyncedBlock()) + 1,
      window: N,
      tags,
      l1Url: L1_URL,
      l1FromBlock: Number(await publicClient.getBlockNumber()) + 1,
      portals: [portal],
      ...extra,
    }
    const path = `${outDir}/${name}.json`
    writeFileSync(path, JSON.stringify(bundle, null, 2))
    console.log(`${name}: ${known.length} secret(s), ${tags.length} tags`)
    return path
  }

  // The Rust CLI, from the bundle alone.
  const run = (bundlePath: string, round: string) => {
    const started = performance.now()
    const stdout = execFileSync(bin, [bundlePath, "--confirm"], { encoding: "utf8" })
    console.log(`${round}: transfer-check wall time ${(performance.now() - started).toFixed(1)} ms`)
    writeFileSync(`${outDir}/${round}-rust.json`, stdout)
    return JSON.parse(stdout) as CheckOutput
  }
  const check = (bundlePath: string, round: string) => {
    const { events } = run(bundlePath, round)
    return events.map(({ tagIndex: _, tagSource: __, confirmedBlock, ...e }) => {
      expect(confirmedBlock).toBe(e.blockNumber)
      return e
    })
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
  probes = []
  const seen2 = (await bobEventsWith(tx2.toString())).filter((e) => e.txHash !== tx1.toString())
  const bobProbes2 = probes.filter((p) => p.preTag.extendedSecret.app.equals(token))
  probes = undefined
  expect(seen2.map((e) => e.txHash)).toEqual([tx2])
  expect(found2).toEqual(seen2)
  console.log("MATCH round 2: a known sender's payment, found through the bundle's tags")

  // Round 3: deposits and a withdrawal. Alice withdraws to a fresh L1 address. The app saw the
  // burn mined, so the bundle lists it with its id.
  const l1Recipient = privateKeyToAccount(generatePrivateKey()).address
  const exit = await tokenService.exitToL1Private(EthAddress.fromString(l1Recipient), "2", {
    withdrawal: sandbox.withdrawal,
    userAccount: alice,
    resolveSpendMetadata: sandbox.resolveSpendMetadata,
    resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
  })
  const burn = await exit.txPromise
  const [burned] = await fetchWithdrawalIds(node, TxHash.fromString(burn.txHash), token)
  const withdrawalId = burned!.withdrawalId.toString() as Hex
  // A SIPA the app broadcast itself: the app knows its commitment. The resolver's is announced.
  const ownSalt = Fr.random()
  const resolverSalt = Fr.random()
  const bundle3 = await exportBundle("bundle-round3", bobProbes2, {
    sipaCommitments: [await computeStealthRecipientHash(ownSalt.toBigInt(), bob.getAddress())],
    withdrawals: [{ withdrawalId, l2Block: burn.blockNumber, recipient: l1Recipient }],
  })

  // The resolver announces its SIPA to Bob (Alice stands in for it), then a relayer sweeps both
  // SIPAs into the portal under their recipient commitments.
  await sandbox.tokenContract.methods
    .notify_sipa_recipient(bob.getAddress(), resolverSalt, true, 0n, 0n)
    .send({ from: alice.getAddress(), fee: { paymentMethod: sandbox.sponsoredFeePaymentMethod } })
  const swept = [
    await l1PortalDeposit({
      oxideStack: sandbox.oxideStack,
      recipient: bob.getAddress(),
      amount: 5n * 10n ** 18n,
      sharedSecretFr: resolverSalt,
    }),
    await l1PortalDeposit({
      oxideStack: sandbox.oxideStack,
      recipient: bob.getAddress(),
      amount: 3n * 10n ** 18n,
      sharedSecretFr: ownSalt,
    }),
  ]
  const expectedDeposits = async () =>
    Promise.all(
      swept.map(async (d) => ({
        commitment: await computeStealthRecipientHash(BigInt(d.sharedSecretSalt), bob.getAddress()),
        amount: d.amount,
        messageKey: d.messageKey,
        leafIndex: d.messageLeafIndex,
        l1Block: Number(d.l1BlockNumber),
        ready: await isL1ToL2MessageReady(node, Fr.fromHexString(d.messageKey)),
      })),
    )
  const depositsOf = (out: CheckOutput) =>
    out.deposits.map(({ l1TxHash: _, ...d }) => d).sort((a, b) => a.l1Block - b.l1Block)

  // Round 3a: the sweeps just landed and the withdrawal waits for its release.
  const out3a = run(bundle3, "round3a")
  expect(out3a.sipas.map((s) => s.salt)).toEqual([resolverSalt.toString()])
  expect(depositsOf(out3a)).toEqual(await expectedDeposits())
  expect(out3a.withdrawals).toEqual([
    {
      withdrawalId,
      proven: (await node.getChainTips()).proven.block.number >= burn.blockNumber,
    },
  ])
  // Bob's PXE sees the same SIPA announcement.
  let pxeSipas: string[] = []
  for (let tries = 0; tries < 45 && pxeSipas.length === 0; tries++) {
    if (tries) await new Promise((r) => setTimeout(r, 2000))
    const head = BlockNumber(Number(await node.getBlockNumber()) + 1)
    pxeSipas = (await fetchSipaEvents(bobWallet, token, bob.getAddress(), { toBlock: head })).map(
      (e) => e.sharedSecretSalt.toString(),
    )
  }
  expect(out3a.sipas.map((s) => s.salt)).toEqual(pxeSipas)
  console.log("MATCH round 3a: the resolver's SIPA and both sweeps, before release")

  // A relayer releases the withdrawal once its epoch is proven. Blocks mined meanwhile also let
  // the deposits' L1→L2 messages land.
  const executor = getAddress(sandbox.withdrawal.tuple!.stablecoinWithdrawalExecutor!)
  const relayer = sandbox.oxideStack.relayerWallet.account!.address
  const deps = {
    node,
    wallet: sandbox.wallet,
    signer: sandbox.teeSigner,
    portal: sandbox.portalDomain,
    executor,
    l1: publicClient,
  }
  const args = { burnTxHash: burn.txHash as Hex, owner: alice.getAddress(), tipRecipient: relayer }
  let call
  for (let attempt = 0; !call; attempt++) {
    try {
      call = await buildWithdrawFinalizationCall(deps, args)
    } catch (error) {
      const waiting =
        error instanceof WithdrawFinalizationError && error.reason === "not-yet-finalizable"
      if (!waiting || attempt >= 24) throw error
      await sendEmptyTx(sandbox.wallet, alice, sandbox.sponsoredFeePaymentMethod)
    }
  }
  const releaseTx = await createExtendedL1Client(
    [L1_URL],
    sandbox.oxideStack.relayerPrivateKey,
    foundry,
  ).sendTransaction({ to: call.to, data: call.data })
  await publicClient.waitForTransactionReceipt({ hash: releaseTx })
  for (const d of swept) {
    while (!(await isL1ToL2MessageReady(node, Fr.fromHexString(d.messageKey))))
      await sendEmptyTx(sandbox.wallet, alice, sandbox.sponsoredFeePaymentMethod)
  }

  // Round 3b: the same bundle, after the release.
  const out3b = run(bundle3, "round3b")
  const reader = new L1WithdrawalFinalizationReader(publicClient, { portal: portal as Hex })
  const releaseTxHash = await reader.resolveL1TxHash(withdrawalId)
  const release = await publicClient.getTransactionReceipt({ hash: releaseTxHash! })
  expect(out3b.withdrawals).toEqual([
    {
      withdrawalId,
      proven: true,
      releaseTxHash,
      releaseBlock: Number(release.blockNumber),
      received: (await reader.receivedIn(releaseTxHash!, l1Recipient))!.toString(),
    },
  ])
  expect(depositsOf(out3b)).toEqual(await expectedDeposits())
  expect(out3b.deposits.every((d) => d.ready)).toBe(true)
  console.log("MATCH round 3b: the withdrawal's release and both deposits ready to claim")
})

type CheckOutput = {
  events: Record<string, unknown>[]
  sipas: { salt: string }[]
  deposits: {
    commitment: string
    amount: string
    messageKey: string
    leafIndex: string
    l1TxHash: string
    l1Block: number
    ready: boolean
  }[]
  withdrawals: Record<string, unknown>[]
}
