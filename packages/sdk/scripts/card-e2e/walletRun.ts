/**
 * The card e2e run through the wallet's code. The wallet's flows, controller, card auth, Card System client, Vault
 * keys and Vault address run as they do in the web wallet. They run over the Card System services and the local
 * network of the Card System repo: only the `CardChain` port, the L2 transactions, is filled by that repo's
 * `PoolMember` and `sendWithPool` (its own pool and enclave), because the wallet's Oxide stack is not running.
 *
 * Start it with `scripts/card-e2e/run.sh`, which starts the network. Every Aztec object that the wallet code sees is
 * the wallet's own: values cross from the Card System repo as hex strings.
 */
import { writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { GrumpkinScalar } from "@aztec-labs/foundation/curves/grumpkin"
import { deriveKeys, PublicKeys } from "@aztec-labs/stdlib/keys"
import { getUserPayloadHash } from "@oxide/oxide-lib/content_hash.js"
import { loadCardVaultArtifact } from "../../../contracts/src/cardVault.js"
import { CardApiClient, createFakeRainSim } from "../../../front-core/src/headless.js"
import { scanVaults, type VaultHandle, type VaultVersion } from "../../src/index.js"
import { deriveVaultKeys, vaultInstance } from "../../src/services/card/vaultKeys.js"
import { createCardController } from "../../../wallet-features/src/flows/card/CardController.js"
import type { CardChain, CardDeps } from "../../../wallet-features/src/flows/card/cardPorts.js"
import { schnorrBindSigner } from "../../../wallet-features/src/flows/card/cardSigners.js"
import { cardStage, cardVault, liveCard, timeline } from "../../../wallet-features/src/card/cardView.js"

// The Card System repo, with its services starter, its L2 client and its pool.
const CARD = process.env.CARD_REPO ?? "/data/worktrees/zkmoney-card/c6-record-2"
const card = {
  services: (await import(`${CARD}/e2e/card/services.ts`)) as typeof import("/data/worktrees/zkmoney-card/c6-record-2/e2e/card/services.ts"),
  l2: (await import(`${CARD}/packages/l2/src/index.ts`)) as typeof import("/data/worktrees/zkmoney-card/c6-record-2/packages/l2/src/index.ts"),
  record: (await import(`${CARD}/packages/card-system/src/record/record.ts`)) as typeof import("/data/worktrees/zkmoney-card/c6-record-2/packages/card-system/src/record/record.ts"),
  pool: {
    member: (await import(`${CARD}/packages/pool/src/member.ts`)) as typeof import("/data/worktrees/zkmoney-card/c6-record-2/packages/pool/src/member.ts"),
    send: (await import(`${CARD}/packages/pool/src/send.ts`)) as typeof import("/data/worktrees/zkmoney-card/c6-record-2/packages/pool/src/send.ts"),
    read: (await import(`${CARD}/packages/pool/src/read.ts`)) as typeof import("/data/worktrees/zkmoney-card/c6-record-2/packages/pool/src/read.ts"),
    wallet: (await import(`${CARD}/packages/pool/src/wallet.ts`)) as typeof import("/data/worktrees/zkmoney-card/c6-record-2/packages/pool/src/wallet.ts"),
    spend: (await import(`${CARD}/packages/pool/src/spend_data.ts`)) as typeof import("/data/worktrees/zkmoney-card/c6-record-2/packages/pool/src/spend_data.ts"),
  },
  runtime: (await import(`${CARD}/packages/runtime/src/aztec_l2.ts`)) as typeof import("/data/worktrees/zkmoney-card/c6-record-2/packages/runtime/src/aztec_l2.ts"),
  chain: (await import(`${CARD}/e2e/src/chain.ts`)) as typeof import("/data/worktrees/zkmoney-card/c6-record-2/e2e/src/chain.ts"),
  deploy: (await import(`${CARD}/e2e/src/pool/deploy.ts`)) as typeof import("/data/worktrees/zkmoney-card/c6-record-2/e2e/src/pool/deploy.ts"),
  fund: (await import(`${CARD}/e2e/src/pool/fund.ts`)) as typeof import("/data/worktrees/zkmoney-card/c6-record-2/e2e/src/pool/fund.ts"),
  user: (await import(`${CARD}/e2e/card/user.ts`)) as typeof import("/data/worktrees/zkmoney-card/c6-record-2/e2e/card/user.ts"),
  // The Card System repo's own copy of the test accounts, so that its wallets accept them.
  accounts: (await import(createRequire(`${CARD}/e2e/package.json`).resolve("@aztec-labs/accounts/testing"))) as typeof import("@aztec-labs/accounts/testing"),
}
const { mineBlock, warpAndSettle } = card.chain

const RESULTS = process.env.CARD_RESULTS ?? "wallet-results.json"
const ARTIFACTS = process.env.CARD_ARTIFACTS ?? `${CARD}/contracts/target`
const PG_URL = process.env.PG_URL ?? "postgres://postgres:postgres@127.0.0.1:22432/postgres"
const NODE = process.env.AZTEC_NODE_URL ?? "http://localhost:22080"
const TOKEN = 10n ** 18n

// Only plain objects, arrays and primitives. A class instance or a proxy (a viem contract) becomes a tag, so no
// getter of it runs while the results are written.
function plain(v: unknown, depth = 0): unknown {
  if (typeof v === "bigint") return v.toString()
  if (v === null || typeof v !== "object") return v
  if (depth > 6) return "<deep>"
  if (Array.isArray(v)) return v.map((x) => plain(x, depth + 1))
  if (v instanceof Date) return v.toISOString()
  if (Object.getPrototypeOf(v) !== Object.prototype) return "<object>"
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x, depth + 1)]))
}
const results: { step: string; ok: boolean; s: number; detail?: unknown }[] = []
const save = () =>
  writeFileSync(RESULTS, JSON.stringify(results, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2))
// Steps that later steps need. Any other failed step is recorded and the run goes on, so one run shows every failure.
const CRITICAL = new Set([
  "deploy pool",
  "deploy registry and set keys",
  "deploy the Partner Collateral account",
  "publish the Vault class",
  "apply through the wallet: bind the card auth key, then the application",
  "create and fund the Vault (400 tokens), register it, and issue the card",
])
async function step<T>(name: string, fn: () => Promise<T>, critical = CRITICAL.has(name)): Promise<T | undefined> {
  const t = performance.now()
  try {
    const out = await fn()
    results.push({ step: name, ok: true, s: Math.round(performance.now() - t) / 1000, detail: plain(out) })
    console.log(`STEP ok   ${name} (${((performance.now() - t) / 1000).toFixed(1)} s)`)
    save()
    return out
  } catch (e) {
    results.push({ step: name, ok: false, s: Math.round(performance.now() - t) / 1000, detail: String((e as Error).stack ?? e).slice(0, 2000) })
    console.log(`STEP FAIL ${name}: ${(e as Error).message}`)
    save()
    if (critical) throw e
    return undefined
  }
}
function check(cond: unknown, what: string): void {
  if (!cond) throw new Error(`check failed: ${what}`)
}
const rpc = (method: string) =>
  fetch(NODE, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] }) })
const miner = setInterval(() => void mineBlock().catch(() => {}), 10_000)

const artifacts = card.l2.loadArtifacts(ARTIFACTS)
const accounts = await card.accounts.getInitialTestAccountsData()
const operator = await card.pool.wallet.accountWallet(accounts[0], {})
const userWallet = await card.pool.wallet.accountWallet(accounts[1], {})
const cardWallet = await card.pool.wallet.accountWallet(accounts[2], {})
const providerKey = card.record.newSecretKey()
const tlsKey = card.record.newSecretKey()
const cosignerKey = card.record.newSecretKey()
let stop: (() => Promise<void>) | undefined

try {
  // ── The network side, as e2e/card/run.ts sets it up ──
  const { pool, settlement } = (await step("deploy pool", () => card.deploy.deployPool(operator))) as Awaited<ReturnType<typeof card.deploy.deployPool>>
  const user = await card.pool.member.joinPool(pool, userWallet)
  const cardMember = await card.pool.member.joinPool(pool, cardWallet)
  await user.wallet.registerSender(cardMember.account, "")
  await cardMember.wallet.registerSender(user.account, "")
  await card.fund.fund(pool, [
    { member: user, amount: 3000n * TOKEN },
    { member: cardMember, amount: 1000n * TOKEN },
  ])
  const registry: unknown = await step("deploy registry and set keys", async () => {
    const { contract: c, instance } = await card.l2.deployRegistry(operator.wallet as never, operator.account, artifacts, operator.account)
    for (const m of [user, cardMember]) await m.wallet.registerContract(instance, artifacts.registry)
    const r = new card.l2.RegistryClient(c, operator.account)
    await r.setRecordKey(0, card.record.publicKeyOf(providerKey)).send({ from: operator.account })
    await r.setRecordKey(1, card.record.publicKeyOf(tlsKey)).send({ from: operator.account })
    await r.setCosignerKey(card.record.publicKeyOf(cosignerKey)).send({ from: operator.account })
    await warpAndSettle(6 * 3600 + 120)
    await mineBlock()
    await mineBlock()
    return r.address
  })
  const pcaKeys = await card.l2.newPcaKeys()
  const pcaInstance = await step("deploy the Partner Collateral account", async () => card.l2.deployPca(
    cardMember,
    artifacts,
    {
      token: pool.token,
      registry: registry as never,
      unitsPerCent: card.l2.UNITS_PER_CENT,
      l1Executor: settlement.destination.executor,
      l1UserPayloadHash: new card.l2.L2Fr(BigInt(getUserPayloadHash(settlement.destination.userPayload).toString())) as never,
      pushRound: 100n * TOKEN,
      // The PCA trusts only Vaults of this class.
      vaultClassId: await card.l2.vaultClassIdOf(artifacts),
    },
    pcaKeys,
  ))
  const pca = (pcaInstance as unknown as { address: never }).address
  // The Vault's exit signal is public state, so the Vault class is published once.
  await step("publish the Vault class", () => card.l2.publishVaultClass(operator.wallet as never, operator.account, artifacts))
  await user.wallet.registerContract(pcaInstance as never, artifacts.pca)
  const vaultConfig = { token: pool.token, pca, registry: registry as never, unitsPerCent: card.l2.UNITS_PER_CENT }
  const l2 = new card.runtime.AztecL2({ card: cardMember, artifacts, vaultConfig: vaultConfig as never, pca, push: settlement.destination, finalTip: "proven" })
  const svc = await card.services.startServices({
    pgUrl: PG_URL,
    l2,
    l2Now: () => l2.now(),
    providerKey,
    tlsKey,
    cosignerKey,
    unitsPerCent: card.l2.UNITS_PER_CENT,
    floatCents: 30_000,
    pushRoundCents: 10_000,
  })
  stop = svc.stop
  const settle = async (rounds = 6) => {
    for (let i = 0; i < rounds; i++) {
      await svc.tick()
      await mineBlock()
      await rpc("nodeDebug_prove")
    }
  }

  // ── The wallet side: wallet objects built from hex strings of the Card System repo ──
  const msk = Fr.fromHexString(accounts[1].secret.toString())
  const walletConfig = {
    token: AztecAddress.fromStringUnsafe(pool.token.toString()),
    pca: AztecAddress.fromStringUnsafe(String(pca)),
    registry: AztecAddress.fromStringUnsafe(String(registry)),
    unitsPerCent: card.l2.UNITS_PER_CENT,
  }
  const version: VaultVersion = { id: "v1", artifact: await loadCardVaultArtifact(), config: walletConfig }
  const walletNode = createAztecNodeClient(NODE)
  const helper = new card.user.CardUser(user, accounts[1], svc.urls)
  const vaultClients = new Map<string, InstanceType<typeof card.l2.VaultClient>>()
  const clientOf = (address: string) => {
    const c = vaultClients.get(address)
    if (!c) throw new Error(`no Vault client for ${address}`)
    return c
  }
  const toCard = async (index: number) => {
    const keys = await card.l2.vaultKeysOf(accounts[1].secret as never, index)
    return { keys, config: { ...vaultConfig, recovery: keys.recovery.publicKey } }
  }
  const vc = (vault: VaultHandle) => clientOf(vault.instance.address.toString())
  const sendFrom = (call: unknown, vault: VaultHandle) =>
    card.pool.send.sendWithPool(user, [call] as never, { additionalScopes: [vc(vault).address] })
  const tx = async (p: Promise<unknown>) => (await p, { txHash: "0x" })
  const chain: CardChain = {
    maxNoteAmount: async () => BigInt(String((pool as { immutables: { maxNoteAmount: bigint } }).immutables.maxNoteAmount)),
    l2Now: async () => BigInt(await l2.now()),
    scan: () => scanVaults({ node: walletNode as never, masterSecret: msk, versions: [version] }),
    handle: async (index) => {
      const keys = await deriveVaultKeys(msk, index)
      const handle = { version, keys, instance: await vaultInstance(version.artifact, version.config, keys) }
      // The wallet and the Card System compute one address from the account secret.
      const { keys: cardKeys, config } = await toCard(index)
      const theirs = (await card.l2.vaultAddress(artifacts, config as never, cardKeys)).toString()
      check(theirs === handle.instance.address.toString(), `vault address ${handle.instance.address.toString()} != ${theirs}`)
      return handle
    },
    register: async () => {},
    createAndFund: async (vault, units) => {
      const { keys: cardKeys, config } = await toCard(vault.keys.index)
      const { instance } = await card.l2.createAndFundVault(user, artifacts, config as never, cardKeys, [units])
      const client = new card.l2.VaultClient(user.wallet as never, artifacts, instance.address, user.account)
      vaultClients.set(vault.instance.address.toString(), client)
      helper.vault = client
      return { txHash: "0x" }
    },
    topUp: async (vault, units) => {
      helper.vault = vc(vault)
      return tx(helper.deposit(units))
    },
    withdraw: (vault, p) =>
      tx(sendFrom(vc(vault).withdraw(p.amount, BigInt(p.nonce), p.expiry, { r: BigInt(p.signature.r), s: BigInt(p.signature.s) }), vault)),
    requestExit: (vault, units) => tx(sendFrom(vc(vault).requestExit(units), vault)),
    completeExit: (vault, units) => tx(sendFrom(vc(vault).completeExit(units), vault)),
    addCardCosigned: (vault, p) =>
      tx(sendFrom(vc(vault).addCardCosigned(p.cardId, BigInt(p.nonce), p.expiry, { r: BigInt(p.signature.r), s: BigInt(p.signature.s) }, p.replacedCardId ?? undefined), vault)),
    setCaps: (vault, caps) => tx(sendFrom(vc(vault).setCaps(caps.perTxnCents, caps.perDayCents), vault)),
    recoverController: async (vault, nonce) => {
      const { keys: cardKeys } = await toCard(vault.keys.index)
      const vault32 = BigInt(vault.instance.address.toString())
      const controller = BigInt(user.account.toString())
      const digest = await card.l2.recoverDigest({ vault: vault32, newController: controller, nonce })
      const sig = card.record.signDigest(digest, cardKeys.recovery.secretKey)
      return tx(sendFrom(vc(vault).recoverController(user.account as never, nonce, sig), vault))
    },
    readState: async (vault) => {
      const c = vc(vault)
      const [controller, caps, exit, cards] = await Promise.all([c.controller(), c.caps(), c.exit(), c.cards()])
      return {
        controller: { current: controller.current as never, pending: controller.pending as never, pendingFrom: controller.pendingFrom },
        caps,
        exit,
        cards,
      }
    },
  }

  const signingKey = GrumpkinScalar.fromBuffer((accounts[1].signingKey as { toBuffer(): Buffer }).toBuffer())
  const publicKeys = PublicKeys.fromString((await deriveKeys(msk)).publicKeys.toString())
  const deps: CardDeps = {
    api: new CardApiClient({
      accountApiUrl: svc.urls.account,
      cardApiUrl: svc.urls.card,
      fetch,
      now: () => Date.now(),
      nonce: () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join(""),
    }),
    chain,
    auth: schnorrBindSigner({
      account: user.account.toString().toLowerCase(),
      masterSecret: msk,
      signingKey,
      salt: Fr.fromHexString(accounts[1].salt.toString()),
      publicKeys,
    }),
    now: () => Date.now(),
    // A wait in a flow is time for the services: run one round of them, as the driver does between steps.
    sleep: () => settle(1),
    unitsPerCent: card.l2.UNITS_PER_CENT,
  }
  const controller = createCardController(deps)
  const sim = createFakeRainSim({ baseUrl: svc.urls.rain, fetch })
  const view = async () => {
    await controller.refresh()
    const state = controller.state.get()
    check(state.overview, `no overview: ${JSON.stringify(state, (_k, v) => (typeof v === "bigint" ? v.toString() : v)).slice(0, 300)}`)
    return state.overview!
  }

  await step("apply through the wallet: bind the card auth key, then the application", async () => {
    await controller.apply({ email: "e2e@example.com", phone: "+15550100", firstName: "E", lastName: "Two", birthDate: "1990-01-01", countryOfResidence: "US" })
    const o = await view()
    check(o.application?.status === "approved", `application ${JSON.stringify(o.application)}`)
    check(cardStage(o) === "set-up", `stage ${cardStage(o)}`)
    return o.application
  })
  const vaultAddress = (await step("create and fund the Vault (400 tokens), register it, and issue the card", async () => {
    const address = await controller.createVault(400n * TOKEN)
    await settle(3)
    await controller.issue(address)
    await settle(4)
    const o = await view()
    check(cardStage(o) === "card", `stage ${cardStage(o)}`)
    return address
  })) as string
  const live = async () => {
    const o = await view()
    const c = liveCard(o)
    check(c?.providerCardId, `no live card ${JSON.stringify(c)}`)
    return { o, c: c!, provider: c!.providerCardId as string }
  }
  await step("funds are available and the card is registered", async () => {
    await settle(3)
    const { o, c } = await live()
    const v = cardVault(o)
    check(v?.availableCents === 40_000, `available ${v?.availableCents}`)
    check(c.registered, "card not registered")
    return { available: v?.availableCents }
  })
  const first = (await step("purchase and settle $18 through the wallet's test controls", async () => {
    const { provider } = await live()
    const p = await sim.purchase({ cardId: provider, cents: 2_000, mcc: "5812" })
    check(p.approved, JSON.stringify(p))
    await sim.settle({ txnId: p.txnId, cents: 1_800 })
    await settle(6)
    const paid = await clientOf(vaultAddress).paid(p.txnId)
    check(paid.total === 1_800n, `paid ${paid.total}`)
    const o = await view()
    const rows = timeline(o.transactions[liveCard(o)!.id] ?? [], o.decisions)
    check(rows.some((r) => r.id === p.txnId && r.cents === -1_800), `history ${JSON.stringify(rows)}`)
    return p
  })) as { txnId: string }
  await step("a purchase above available funds is declined, with a reason in the history", async () => {
    const { provider } = await live()
    const p = await sim.purchase({ cardId: provider, cents: 50_000, mcc: "5411" })
    check(!p.approved, JSON.stringify(p))
    const o = await view()
    const rows = timeline(Object.values(o.transactions).flat(), o.decisions)
    check(rows.some((r) => r.status === "declined" && r.declineCode), `no decline row ${JSON.stringify(rows)}`)
    return rows.find((r) => r.status === "declined")
  })
  await step("a refund of $5 reaches the Vault", async () => {
    const { provider } = await live()
    const before = await card.pool.read.balanceOf(user, clientOf(vaultAddress).address)
    await sim.refund({ cardId: provider, cents: 500 })
    await settle(6)
    const after = await card.pool.read.balanceOf(user, clientOf(vaultAddress).address)
    check(after - before === 500n * card.l2.UNITS_PER_CENT, `balance ${before} -> ${after}`)
    return { before, after }
  }, false)
  await step("lock declines new purchases, unlock approves again", async () => {
    const { c, provider } = await live()
    await controller.lock(c.id)
    const p = await sim.purchase({ cardId: provider, cents: 100 })
    check(!p.approved, "locked purchase approved")
    await controller.unlock(c.id)
    const q = await sim.purchase({ cardId: provider, cents: 100 })
    check(q.approved, "unlocked purchase declined")
    return { locked: p.approved, unlocked: q.approved }
  })
  await step("replace the card: the new card is added to the same Vault, the old one declines", async () => {
    const { c, provider } = await live()
    await controller.replace(c.id)
    await settle(4)
    const { c: next } = await live()
    check(next.id !== c.id, "same card after replace")
    check(next.vault?.toLowerCase() === vaultAddress.toLowerCase(), "new Vault")
    const old = await sim.purchase({ cardId: provider, cents: 100 })
    check(!old.approved, "old card approved after replacement")
    const p = await sim.purchase({ cardId: next.providerCardId as string, cents: 1_000 })
    check(p.approved, "new card declined")
    await sim.settle({ txnId: p.txnId })
    await settle(6)
    return { next: next.id }
  }, false)
  await step("fast withdrawal of 50 tokens through the wallet, and a refusal above available funds", async () => {
    const before = await card.pool.read.balanceOf(user)
    await controller.fastWithdraw(vaultAddress, 50n * TOKEN)
    const after = await card.pool.read.balanceOf(user)
    check(after - before === 50n * TOKEN, `user ${before} -> ${after}`)
    const refused = await controller.fastWithdraw(vaultAddress, 10_000n * TOKEN).then(() => "paid", (e: { code?: string }) => e.code)
    check(refused === "card.withdrawNotAvailable", `refusal ${refused}`)
    return { moved: after - before, refused }
  }, false)
  await step("a cap change is pending and shows in the wallet's caps view", async () => {
    await controller.setCaps(vaultAddress, { perTxnCents: 5_000n, perDayCents: 50_000n })
    await settle(2)
    const o = await view()
    const state = o.chain[vaultAddress.toLowerCase()]
    check(state && state.caps.pendingFrom !== 0n, `no pending caps ${JSON.stringify(state?.caps, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`)
    return { pendingFrom: state!.caps.pendingFrom }
  }, false)
  await step("recovery: a scan from the account secret finds the Vault again", async () => {
    await controller.recover()
    const o = await view()
    check(o.vaults.some((v) => v.address.toLowerCase() === vaultAddress.toLowerCase()), "Vault missing after recovery")
    return o.vaults.length
  }, false)
  await step("independent withdrawal: request, card lock, collect after the delay", async () => {
    await mineBlock() // a fresh anchor for the direct change
    await controller.requestExit(vaultAddress, 100n * TOKEN)
    await warpAndSettle(3700)
    await mineBlock()
    await settle(3)
    const o = await view()
    check(liveCard(o)?.locked, "card not locked after the exit request")
    const early = await controller.completeExit(vaultAddress).then(() => "paid", (e: Error) => e.message.slice(0, 100))
    check(early !== "paid", "collected before the payout time")
    await warpAndSettle(42 * 86400 + 600)
    await mineBlock()
    await mineBlock()
    const before = await card.pool.read.balanceOf(user)
    await controller.completeExit(vaultAddress)
    const after = await card.pool.read.balanceOf(user)
    check(after - before === 100n * TOKEN, `user ${before} -> ${after}`)
    return { early, collected: after - before }
  }, false)
  void first
} finally {
  clearInterval(miner)
  save()
  await stop?.().catch(() => {})
  const failed = results.filter((r) => !r.ok).length
  console.log(`RESULT ${results.length - failed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}
