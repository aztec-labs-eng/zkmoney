/**
 * Frozen-v4 exit runtime — the device-side implementation behind wallet-mobile's
 * MobileV4Prover. Boots the frozen v4 wallet/PXE against the v4 store, re-establishes
 * the account, and drives the refund-era frozen-notes escape end to end as a list of
 * EXIT UNITS — the account unit plus one per eligible paylink escrow:
 * enumerate/discover → prove (buildFrozenNotesRefundProof with a RemoteTeeSigner
 * co-signature) → submit (refundFrozenNotes, per un-landed unit).
 *
 * L1 reads (freeze archive, TEE binding, spent-nullifier checks) use a read-only client;
 * the L1 writes (refundFrozenNotes per unit) use a wallet client built from the stealth
 * scalar — the signer only; every proof binds the caller-resolved l1Recipient (the user's
 * own v5 SIPA address), tip 0 (the permissionless self-service refund). The stealth
 * scalar, the paylink descriptor links, and the tagging secrets are spendable secrets:
 * none of them is ever logged — log only txHash/row-key identifiers.
 *
 * v4-origin on purpose (JS-with-.d.ts, like prover-mobile-v4): every @aztec/@obsidion/
 * @oxide import below resolves into generations/v4/node_modules via the Metro resolver,
 * so proof material and the portal wrapper stay in one realm through submission.
 */
import { createLogger } from "@aztec/foundation/log"
import { makeFetch } from "@aztec/foundation/json-rpc/client"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Contract } from "@aztec/aztec.js/contracts"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { TxHash } from "@aztec/stdlib/tx"
import { siloNoteHash, computeUniqueNoteHash } from "@aztec/stdlib/hash"
import { getPXEConfig } from "@aztec/pxe/config"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { OxidePortalContract, PoolAbi } from "@oxide/l1-contracts"
import { toRewardContextArgs } from "@oxide/l1-contracts/pool.js"
import { RemoteTeeSigner } from "@oxide/oxide-client/remote_signer.js"
import { resolveArchive } from "@oxide/oxide-client/archive_ref.js"
import { buildProcessRefundFrozenNotesRequest } from "@oxide/oxide-client/atlatl/process_refund_requests.js"
import * as frozenNotesApi from "@oxide/oxide-client/frozen_notes.js"
import { buildSeedCapsule } from "@oxide/oxide-client/capsules.js"
import { collectTokenEffects } from "@oxide/oxide-client/token_operations_collector.js"
import { computeNoteNullifier } from "@oxide/oxide-lib/hash.js"
import { MAX_FROZEN_NOTES_PER_REFUND, TX_AMOUNT_CAP } from "@oxide/oxide-lib/oxide_constants.gen.js"
import {
  ObsidionWallet,
  ObsidionAlphaTestWallet,
  ContractService,
  DEFAULT_CONTRACTS,
  PaylinkService,
  derivePaylinkKeys,
  registerPaylinkContractWithKeys,
} from "@obsidion/sdk-impl-v4"
// Deep import: the resolver isn't on the v4 sdk snapshot's exports map (only the paylinkKeys
// helpers are barrel-re-exported). Resolves via generationV4Resolver's non-exports path-join
// fallback — the only loader for this v4-origin module — same reason v4-exit.test.ts reaches it
// by a relative path.
import { makePaylinkSpendMetadataResolver } from "@obsidion/sdk-impl-v4/dist/services/paylink/paylinkSpendMetadata.js"
import { NodeContractServiceStorage } from "@obsidion/contracts"
import { foundry, sepolia } from "viem/chains"
import { encodeFunctionData } from "viem"

// The L1 client key is never used to sign here (reads only: freeze archive,
// TEE binding, refund witnesses) but createExtendedL1Client requires one.
const READ_ONLY_L1_KEY = "0x0000000000000000000000000000000000000000000000000000000000000001"

const ARCHIVE_RESOLVE_ATTEMPTS = 10
const ARCHIVE_RESOLVE_DELAY_MS = 3_000

// Anchor-state witnesses decay: the node serves historical world state only for a rolling
// window (~80 blocks) behind its tip, while the freeze anchor is fixed forever. Persist each
// witness response the first time it is fetched so a later run — after the node has pruned
// the anchor state — can still build the proof. Only these three methods are cached; every
// other read comes from the block store, which never prunes.
const ANCHOR_WITNESS_METHODS = new Set([
  "node_getBlockHashMembershipWitness",
  "node_getLowNullifierMembershipWitness",
  "node_getNoteHashMembershipWitness",
])

/**
 * JSON-RPC fetch with a persistent read-through cache over the anchor-witness methods.
 * Keys include the full params (anchor hash / reference block), so entries are naturally
 * scoped to one freeze; a re-freeze produces new keys. Empty and error responses are
 * never cached — a witness miss must stay retryable.
 */
function makeWitnessCachingFetch(cache) {
  const realFetch = makeFetch([1, 2, 3], false)
  const keyFor = (req) => `v4exit_witness:${req.method}:${JSON.stringify(req.params)}`
  return async (host, body, extraHeaders = {}, noRetry) => {
    const requests = Array.isArray(body) ? body : [body]
    const hits = new Map()
    for (const req of requests) {
      if (!ANCHOR_WITNESS_METHODS.has(req.method)) continue
      const stored = await cache.getItem(keyFor(req))
      if (stored !== null) hits.set(req.id, JSON.parse(stored))
    }
    const missResponses = new Map()
    let headers
    const misses = requests.filter((r) => !hits.has(r.id))
    if (misses.length > 0) {
      const real = await realFetch(host, misses, extraHeaders, noRetry)
      headers = real.headers
      const arr = Array.isArray(real.response) ? real.response : [real.response]
      for (const resp of arr) missResponses.set(resp.id, resp)
      for (const req of misses) {
        const resp = missResponses.get(req.id)
        if (
          ANCHOR_WITNESS_METHODS.has(req.method) &&
          resp &&
          resp.error === undefined &&
          resp.result != null
        ) {
          await cache.setItem(keyFor(req), JSON.stringify(resp.result))
        }
      }
    }
    const response = requests.map((req) =>
      hits.has(req.id)
        ? { id: req.id, jsonrpc: "2.0", result: hits.get(req.id) }
        : missResponses.get(req.id),
    )
    return { response, headers: headers ?? new Headers() }
  }
}

// Mirror of aztec-nr NoteStage::SETTLED — any note read out of the note store lives in the tree.
const NOTE_STAGE_SETTLED = 3

/**
 * Enumerate the candidate frozen notes for this owner and compute each note's
 * siloed nullifier — BEFORE any spent-filter. The candidate set is a pure read of
 * the frozen L2 state (the on-chain refund does not mutate the frozen rollup), so
 * it is stable across app restarts and survives a landed refund. This is the set
 * the landed-check reads: after a refund lands the refundable set is empty, but the
 * candidate nullifiers still exist and their spentness is the landed signal.
 *
 * Cap-aware, matching oxide-client's getRefundableFrozenNotes intent: the stock
 * helper simulates withdraw(FULL balance) and the withdraw circuit asserts
 * amount <= TX_AMOUNT_CAP, so a balance above the cap never enumerates. Chunk to
 * min(balance, cap); the refund itself is uncapped and spends whole notes.
 */
async function enumerateCandidateNotes(contract, owner, resolveSpendMetadata) {
  const balance = (await contract.methods.balance_of_private(owner).simulate({ from: owner })).result
  if (balance === 0n) return []
  const amount = balance > TX_AMOUNT_CAP ? TX_AMOUNT_CAP : balance
  if (amount < balance) {
    console.log(
      `[v4exit] balance ${balance} exceeds the per-tx cap ${TX_AMOUNT_CAP} — enumerating a capped chunk (exit takes multiple rounds)`,
    )
  }
  const seedCapsule = buildSeedCapsule(contract.address)
  // Recipient doesn't affect note selection; withdraw only rejects zero.
  const arbitraryRecipient = EthAddress.fromNumber(1)
  const simulation = await contract.methods
    .withdraw(owner, arbitraryRecipient, amount, 0n, 0n)
    .with({ capsules: [seedCapsule] })
    .simulate({ from: owner })
  console.log("[v4exit] collecting token effects…")
  // Simulator is shared ACVMRNSimulator (nightly Fr). v4 collectTokenEffects'
  // AztecAddress.fromFieldUnsafe rejects foreign Fr (instanceof BaseField).
  // Re-mint into this realm. Requires @oxide/* to resolve into generations/v4
  // (wildcard exports) — otherwise collector stays on nightly Fr too and remint
  // still fails.
  console.log(`[v4exit] re-minting ${simulation.offchainEffects.length} offchain effects into the v4 realm`)
  const effects = simulation.offchainEffects.map((e) => ({
    contractAddress: AztecAddress.fromString(e.contractAddress.toString()),
    data: e.data.map((d) => Fr.fromString(d.toString())),
  }))
  const notes = collectTokenEffects(contract.address, effects).nullifiedNotes
  console.log(`[v4exit] ${notes.length} nullified-note candidates; computing nullifiers…`)
  return withNullifiers(notes, contract.address, resolveSpendMetadata)
}

/** Pair each NullificationEffectData with its siloed nullifier via the owner's resolver. */
async function withNullifiers(notes, tokenAddress, resolveSpendMetadata) {
  return Promise.all(
    notes.map(async (note, i) => {
      let step = "resolveSpendMetadata"
      try {
        const spendMeta = await resolveSpendMetadata(note)
        step = "computeNoteNullifier"
        const nullifier = await computeNoteNullifier(
          note.provenNoteHash,
          tokenAddress,
          spendMeta.masterNullifierHidingKey,
        )
        return { note, nullifier }
      } catch (err) {
        console.error(`[v4exit] candidate enumeration failed at ${step} (note ${i}):`, err?.stack ?? err)
        throw err
      }
    }),
  )
}

/**
 * Discover an unclaimed paylink's escrowed AssertedToken note(s) straight from the PXE
 * note store and reconstruct the NullificationEffectData the refund proof consumes —
 * WITHOUT simulating a spend (a paylink has no account entrypoint to simulate through).
 * Inlined from packages/sdk/src/services/paylink/paylinkEscrowNotes.ts (the v5-tree
 * adapter, not present in the v4 snapshot) — keep the two in step. Packed AssertedNote
 * items: [0] amount [1] randomness [2..5] K1 signature {sLo,sHi,rLo,rHi}. Realm-free
 * mirror of the field mapping: wallet-mobile v4ProverRuntime.noteDaoToNullificationEffectFields.
 */
async function discoverEscrowNotes(pxe, tokenAddress, paylinkAddress, scopes) {
  if (typeof pxe.syncContractNotes !== "function") {
    throw new Error(
      "v4 exit: PXE.syncContractNotes is missing — the v4 snapshot's pxe patch was not applied",
    )
  }
  const daos = await pxe.syncContractNotes(tokenAddress, scopes, { owner: paylinkAddress })
  const escrow = daos.filter((d) => d.owner.equals(paylinkAddress))
  const notes = await Promise.all(
    escrow.map(async (dao) => {
      const items = dao.note.items
      if (items.length < 6) {
        throw new Error(`v4 exit: expected >=6 packed AssertedNote fields, got ${items.length}`)
      }
      const siloedNoteHash = await siloNoteHash(tokenAddress, dao.noteHash)
      const provenNoteHash = await computeUniqueNoteHash(dao.noteNonce, siloedNoteHash)
      return {
        amount: items[0],
        owner: dao.owner,
        randomness: items[1],
        storageSlot: dao.storageSlot,
        provenNoteHash,
        metadataStage: NOTE_STAGE_SETTLED,
        metadataMaybeNoteNonce: dao.noteNonce,
        // Wire order matches Noir Signature { s_lo, s_hi, r_lo, r_hi }.
        signature: { sLo: items[2], sHi: items[3], rLo: items[4], rHi: items[5] },
        creationTxHash: dao.txHash,
      }
    }),
  )
  // A fully-claimed/spent escrow has no active notes; a zero-amount note can't be exited.
  return notes.filter((n) => n.amount.toBigInt() > 0n)
}

/**
 * The refundable subset of the candidates: drop notes whose nullifier is already
 * spent on L1, then cap to MAX_FROZEN_NOTES_PER_REFUND per round. These are the
 * notes the proof is built over.
 *
 * This module (candidate-vs-refundable split, per-unit cache-or-reprove, the
 * per-unit landed candidate-nullifier check, the landed-skip submit loop, the tip-0
 * submit, the escrow note-field mapping) is v4-realm and can't run under vitest; its
 * algorithms are unit-tested via the realm-free MIRRORS in
 * wallet-mobile/src/migration/v4ProverRuntime.ts (selectRefundableNotes / resolveExitProof /
 * landedFromCandidates / buildRefundSubmitArgs / noteDaoToNullificationEffectFields /
 * unitLanded / allUnitsLanded / selectUnitsToSubmit / aggregateExitTotal / rowsToFlip).
 * Keep the two in step — if you change the shape here, update that mirror and its test.
 */
async function refundableFromCandidates(portal, candidates) {
  const spent = await Promise.all(candidates.map((c) => portal.isRefundNullifierSpent(c.nullifier)))
  const refundable = candidates.filter((_, i) => !spent[i]).map((c) => c.note)
  if (refundable.length > MAX_FROZEN_NOTES_PER_REFUND) {
    console.log(
      `[v4exit] ${refundable.length} refundable notes — proving the first ${MAX_FROZEN_NOTES_PER_REFUND} this round`,
    )
    return refundable.slice(0, MAX_FROZEN_NOTES_PER_REFUND)
  }
  return refundable
}

/**
 * Clamp the node's chain view at the freeze anchor block. The refund proof reads the
 * world as of the anchor (the proven boundary the portal froze at), but an uncapped PXE
 * syncs to the tip and processes post-anchor blocks — marking anchor-state-unspent notes
 * as spent and surfacing post-anchor notes that can never prove. Capping the tips and
 * block ranges makes the PXE, enumeration, and escrow discovery all see anchor state.
 * Witness/proof methods pass through untouched (their params already pin the anchor).
 */
function clampNodeView(node, anchor) {
  const anchorBlockId = { number: anchor.number, hash: anchor.hash }
  const anchorTip = {
    block: anchorBlockId,
    checkpoint: { number: anchor.checkpointNumber, hash: anchor.checkpointHash },
  }
  const clampBlockId = (id) => (id.number > anchor.number ? anchorBlockId : id)
  const clampTip = (tip) => (tip.block.number > anchor.number ? anchorTip : tip)
  const overrides = {
    getBlockNumber: async () => Math.min(await node.getBlockNumber(), anchor.number),
    getProvenBlockNumber: async () => Math.min(await node.getProvenBlockNumber(), anchor.number),
    getL2Tips: async () => {
      const tips = await node.getL2Tips()
      return {
        proposed: clampBlockId(tips.proposed),
        checkpointed: clampTip(tips.checkpointed),
        proven: clampTip(tips.proven),
        finalized: clampTip(tips.finalized),
      }
    },
    getBlocks: async (from, limit, ...rest) => {
      if (from > anchor.number) return []
      return node.getBlocks(from, Math.min(limit, anchor.number - from + 1), ...rest)
    },
    getCheckpointedBlocks: async (from, limit, ...rest) => {
      if (from > anchor.number) return []
      const blocks = await node.getCheckpointedBlocks(from, limit, ...rest)
      return blocks.filter((b) => b.block.number <= anchor.number)
    },
    getCheckpoints: async (from, limit, ...rest) => {
      if (from > anchor.checkpointNumber) return []
      const cps = await node.getCheckpoints(from, limit, ...rest)
      return cps.filter((c) => c.checkpoint.number <= anchor.checkpointNumber)
    },
    getBlock: async (n, ...rest) => {
      if (n === "latest") return node.getBlock(anchor.number, ...rest)
      return typeof n === "number" && n > anchor.number ? undefined : node.getBlock(n, ...rest)
    },
    getBlockHeader: async (n, ...rest) => {
      if (n === "latest") return node.getBlockHeader(anchor.number, ...rest)
      return typeof n === "number" && n > anchor.number ? undefined : node.getBlockHeader(n, ...rest)
    },
  }
  return new Proxy(node, { get: (target, prop) => overrides[prop] ?? target[prop] })
}

/** Resolve the freeze anchor {number, hash, checkpointNumber, checkpointHash}, or null pre-freeze. */
async function resolveFreezeAnchor(node, portal) {
  const frozenRoot = await portal.getFreezeArchive()
  if (frozenRoot.equals(Fr.ZERO)) return null
  const block = await node.getBlockByArchive(frozenRoot)
  if (!block) throw new Error(`v4 exit: no block found for freeze archive ${frozenRoot}`)
  const hash = (await block.hash()).toString()
  let checkpointHash = hash
  try {
    const cps = await node.getCheckpoints(block.checkpointNumber, 1)
    const cpHash = await cps?.[0]?.checkpoint?.hash?.()
    if (cpHash) checkpointHash = cpHash.toString()
  } catch {
    // fall back to the anchor block hash — only surfaced in tip events, never verified
  }
  return { number: Number(block.number), hash, checkpointNumber: block.checkpointNumber, checkpointHash }
}

export async function createV4ExitRuntime(args) {
  // Exit-flow SubsidyManager bound to this portal — pays the executor, since the exit tips zero.
  const exitSubsidyManager = args.exitSubsidyManager
  const rawNode = args.witnessCache
    ? createAztecNodeClient(args.nodeUrl, {}, makeWitnessCachingFetch(args.witnessCache))
    : createAztecNodeClient(args.nodeUrl)

  // Anchor-clamp the node BEFORE the PXE boots: everything downstream must see the
  // chain as of the freeze anchor, not the live tip.
  const earlyChain = args.l1ChainId === sepolia.id ? sepolia : foundry
  const earlyL1 = createExtendedL1Client([args.l1RpcUrl], READ_ONLY_L1_KEY, earlyChain)
  const earlyPortal = new OxidePortalContract(earlyL1, args.portalAddress)
  const anchor = await resolveFreezeAnchor(rawNode, earlyPortal)
  if (anchor) {
    console.log(`[v4exit] freeze anchor: block ${anchor.number} (checkpoint ${anchor.checkpointNumber}) — clamping node view`)
  } else {
    console.log("[v4exit] portal not frozen yet — node view unclamped")
  }
  const node = anchor ? clampNodeView(rawNode, anchor) : rawNode
  const pxeConfig = Object.assign(getPXEConfig(), {
    proverEnabled: true,
    dataDirectory: args.dataDirectory,
    l1ChainId: args.l1ChainId,
  })
  const WalletClass = args.isTestAccount ? ObsidionAlphaTestWallet : ObsidionWallet
  console.log(`[v4exit] creating v4 wallet/PXE (store ${args.dataDirectory}, node ${args.nodeUrl})…`)
  const wallet = await WalletClass.create(node, pxeConfig, {
    loggers: {
      pxe: createLogger("pxe:v4exit"),
      store: createLogger("pxe:v4exit:store"),
      prover: createLogger("pxe:v4exit:prover"),
    },
    proverOrOptions: args.prover,
    store: args.store,
    simulator: args.simulator,
  })

  // The v4 account manager reads this class's own singleton (a different class
  // object than front-core's nightly ContractService — no cross-generation bleed).
  // Isolated in-memory storage pinned to the FROZEN registry slot: the mobile
  // storage adapter shares AsyncStorage caches with the canonical stack, which
  // would serve the CANONICAL generation's addresses here.
  const contractStorage = new NodeContractServiceStorage(args.contractServiceVersion, args.network)
  const contractService = ContractService.getInstance(
    contractStorage,
    node,
    wallet.pxe,
    args.network,
    args.contractOptions,
    args.contractOptions?.addressRegistryURL,
    args.contractOptions?.artifactRegistryURL,
  )

  console.log("[v4exit] re-establishing v4 account…")
  const account = await wallet.createObsidionAccount(Fr.fromString(args.secretKey), args.authProvider)
  console.log(`[v4exit] account ${account.getAddress().toString()}`)
  const resolveSpendMetadata = await account.makeSpendMetadataResolver()

  console.log("[v4exit] resolving assertedToken from the frozen registry…")
  const tokenAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.assertedToken)
  console.log(`[v4exit] assertedToken address: ${tokenAddress ? tokenAddress.toString() : "MISSING"}`)
  if (!tokenAddress) {
    throw new Error("v4 exit: frozen address registry has no assertedToken address")
  }
  const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.assertedToken)
  console.log(`[v4exit] token artifact loaded (${tokenArtifact?.name})`)
  // Register the instance into THIS PXE (fresh store has none; Contract.at doesn't register).
  const tokenInstance = await node.getContract(tokenAddress)
  if (!tokenInstance) {
    throw new Error(`v4 exit: assertedToken instance not found on the frozen node at ${tokenAddress}`)
  }
  await wallet.pxe.registerContract({ instance: tokenInstance, artifact: tokenArtifact })
  console.log("[v4exit] token instance registered in the v4 PXE")
  const token = await Contract.at(tokenAddress, tokenArtifact, wallet)

  // Thin PaylinkService for reconstructPaylinkContract only — that path touches
  // wallet + contractService, never tokenService/registry.
  const paylinkService = new PaylinkService(wallet, account, undefined, contractService, undefined, undefined)

  const chain = args.l1ChainId === sepolia.id ? sepolia : foundry
  const l1Client = createExtendedL1Client([args.l1RpcUrl], READ_ONLY_L1_KEY, chain)
  const portal = new OxidePortalContract(l1Client, args.portalAddress)

  // Write path (submitWithdrawal only): a wallet client keyed by the stealth scalar.
  // The recipient is the caller-resolved SIPA address bound into each proof; the
  // stealth EOA only pays gas. The scalar is a spendable secret — never log the key.
  const writeClient = createExtendedL1Client([args.l1RpcUrl], args.stealthKey, chain)
  const writePortal = new OxidePortalContract(writeClient, args.portalAddress)

  // KTD2: the enclave co-signs for the portal it is registered against — bind
  // the manifest enclaveUrl to the FROZEN portal, cross-checked on-chain.
  console.log(`[v4exit] connecting RemoteTeeSigner at ${args.enclaveUrl} (portal ${args.portalAddress})…`)
  const teeSigner = await RemoteTeeSigner.connect(args.enclaveUrl, portal)
  console.log("[v4exit] RemoteTeeSigner connected")

  const descriptors = args.paylinkDescriptors ?? []

  // Exit units: the account unit plus one per paylink descriptor. Each carries its
  // own candidates (pre-spent-filter, the landed evidence), refundable notes, and
  // proof material. Built by runEnumeration; null until then. All v4-realm material
  // stays inside this closure — only strings/booleans/amount strings cross out.
  let units = null

  // Reconstruct one paylink in-realm from its descriptor and discover its escrow
  // notes. Never log the link or tagging secret — identify the unit by txHash only,
  // and keep both out of the thrown message (a foreign/malformed taggingSecret makes
  // Fr.fromString embed it in its error) so nothing secret reaches the record.
  async function buildEscrowUnit(descriptor) {
    const short = String(descriptor.txHash).slice(0, 10)
    let step = "parse"
    try {
      const parsed = await PaylinkService.parsePaylinkUrl(descriptor.link)
      step = "deriveKeys"
      const keyMaterial = await derivePaylinkKeys({
        secretKey: parsed.secret,
        taggingSecret: Fr.fromString(descriptor.taggingSecret),
      })
      step = "reconstruct"
      const { instance } = await paylinkService.reconstructPaylinkContract(
        parsed.paylinkType,
        parsed.secret,
        parsed.initHash,
        keyMaterial.publicKeys,
      )
      const artifact = await contractService.getArtifactForContract(parsed.paylinkType)
      // Re-register with the FULL key material (reconstruct registers without the
      // tagging key) so the escrow note decrypts under the paylink scope.
      step = "register"
      await registerPaylinkContractWithKeys({ wallet, instance, artifact, keyMaterial })
      step = "discover"
      const escrowNotes = await discoverEscrowNotes(wallet.pxe, token.address, instance.address, [
        instance.address,
        account.getAddress(),
      ])
      console.log(`[v4exit] escrow unit ${short}…: ${escrowNotes.length} note(s) discovered`)
      const resolver = makePaylinkSpendMetadataResolver(
        instance,
        TxHash.fromString(parsed.txHash),
        keyMaterial,
      )
      const candidates = await withNullifiers(escrowNotes, token.address, resolver)
      return { key: descriptor.txHash, kind: "escrow", resolver, candidates, notes: [], proof: null }
    } catch (err) {
      // Log the class name + step only — never err.message/stack (it can carry the
      // descriptor's link or tagging secret) and never the descriptor itself.
      console.error(`[v4exit] escrow unit ${short}… failed at ${step}: ${err?.name ?? "Error"}`)
      throw new Error(`v4 exit: paylink ${short}… failed at ${step}`)
    }
  }

  // Enumerate every unit's candidates and derive its refundable set. A per-descriptor
  // build failure (unparseable link, reconstruct/discover error, codec divergence, a
  // v5-era row that passed local eligibility) DROPS that escrow unit with a warning —
  // it must not abort the account exit or sibling escrows (same skip-not-fail philosophy
  // as the front-core decode gate). A prove/submit failure later still fails the record.
  async function runEnumeration() {
    const accountCandidates = await enumerateCandidateNotes(
      token,
      account.getAddress(),
      resolveSpendMetadata,
    )
    const built = [
      { key: "account", kind: "account", resolver: resolveSpendMetadata, candidates: accountCandidates, notes: [], proof: null },
    ]
    for (const descriptor of descriptors) {
      try {
        built.push(await buildEscrowUnit(descriptor))
      } catch (err) {
        console.warn(`[v4exit] escrow unit skipped (build failed): ${err?.message ?? "unknown"}`)
      }
    }
    const anchorBlockNumber = await freezeAnchorBlockNumber()
    for (const unit of built) {
      if (anchorBlockNumber != null && unit.candidates.length) {
        unit.candidates = await dropPostAnchorCandidates(unit.candidates, anchorBlockNumber, unit.key)
      }
      unit.notes = unit.candidates.length
        ? await refundableFromCandidates(portal, unit.candidates)
        : []
    }
    units = built
    return units
  }

  /** The freeze anchor's block number, or null while the portal isn't frozen yet. */
  async function freezeAnchorBlockNumber() {
    const frozenRoot = await portal.getFreezeArchive()
    if (frozenRoot.equals(Fr.ZERO)) return null
    const block = await node.getBlockByArchive(frozenRoot)
    return block ? Number(block.number) : null
  }

  // The portal freezes at the PROVEN checkpoint boundary, which trails the pending chain —
  // notes created after that anchor block are outside the escape door: the freeze archive
  // cannot contain them, so they can never prove nor be refunded. Drop them from candidates
  // so they neither poison the unit's proof (ancestry hint failure) nor hold its landed
  // flip hostage on a nullifier that will never be spent.
  async function dropPostAnchorCandidates(candidates, anchorBlockNumber, unitKey) {
    const kept = []
    for (const c of candidates) {
      const eff = await node.getTxEffect(c.note.creationTxHash)
      const blockNum = eff ? Number(eff.l2BlockNumber) : null
      if (blockNum != null && blockNum <= anchorBlockNumber) {
        kept.push(c)
      } else {
        console.warn(
          `[v4exit] unit ${unitKey}: dropping note of ${c.note.amount.toBigInt()} created at ` +
            `block ${blockNum ?? "?"} — after the freeze anchor (${anchorBlockNumber}); ` +
            `not exitable via the escape door`,
        )
      }
    }
    return kept
  }

  async function ensureUnits() {
    if (units === null) await runEnumeration()
    return units
  }

  // Per-unit landed evidence: EVERY candidate nullifier is spent on L1. Candidate
  // (pre-spent-filter) evidence survives landing. Requiring all — not just the first —
  // means a unit with more candidates than MAX_FROZEN_NOTES_PER_REFUND (one round only
  // refunds a capped slice) reads landed exactly when nothing refundable remains, never
  // after a first partial round (which would strand notes, overstate the amount, and
  // mis-flip the row). Empty units are never landed. Mirror: v4ProverRuntime.unitLanded.
  async function unitLanded(unit) {
    if (unit.candidates.length === 0) return false
    const spent = await Promise.all(
      unit.candidates.map((c) => portal.isRefundNullifierSpent(c.nullifier)),
    )
    return spent.every(Boolean)
  }

  // Build the escape-door proof over one unit's refundable set and cache it on the
  // unit. v4-realm material never leaves this closure — submitWithdrawal consumes it.
  async function buildUnitProof(unit, l1Recipient) {
    if (unit.proof && unit.proof.l1Recipient === l1Recipient) return unit.proof.material
    if (unit.notes.length === 0) {
      throw new Error(`v4 exit: unit ${unit.key} has no refundable notes to prove`)
    }
    const frozenRoot = await portal.getFreezeArchive()
    if (frozenRoot.equals(Fr.ZERO)) {
      throw new Error(
        "v4 exit: the frozen portal has not been frozen on L1 yet — freeze it " +
          "(relayer/harness owner path) before building the escape proof",
      )
    }

    // The archive resolves only once the node serves the freeze-checkpoint
    // block AND its successor; a quiet demoted chain may lag a little.
    let archive
    for (let i = 0; ; i++) {
      try {
        archive = await resolveArchive(node, frozenRoot)
        break
      } catch (err) {
        if (i >= ARCHIVE_RESOLVE_ATTEMPTS - 1) throw err
        await new Promise((r) => setTimeout(r, ARCHIVE_RESOLVE_DELAY_MS))
      }
    }

    console.log(`[v4exit] building refund proof for unit ${unit.key} (${unit.notes.length} notes)…`)
    const { proof, finalization } = await frozenNotesApi.buildFrozenNotesRefundProof(portal, {
      node,
      signer: teeSigner,
      l2Token: token.address,
      archive,
      l1Recipient: EthAddress.fromString(l1Recipient),
      notes: unit.notes,
      processorTip: 0n,
      resolveSpendMetadata: unit.resolver,
    })

    const amount = unit.notes.reduce((sum, n) => sum + n.amount.toBigInt(), 0n)
    const material = {
      amount,
      proof: new Uint8Array(proof),
      nullifiers: finalization.nullifiers,
      signature: finalization.signature,
    }
    unit.proof = { l1Recipient, material }
    return material
  }

  // The next unspent slice of a unit, with the batch index it belongs to. Batch identity is
  // derived from on-chain spentness rather than counted client-side, so a retry of an
  // unexecuted batch reuses its index and an executed one advances it — nothing to lose
  // across a reboot. One spentness pass feeds both the slice and the index.
  async function selectFreshBatch(unit) {
    const spent = await Promise.all(
      unit.candidates.map((c) => portal.isRefundNullifierSpent(c.nullifier)),
    )
    const unspent = unit.candidates.filter((_, i) => !spent[i])
    const slice = unspent.slice(0, MAX_FROZEN_NOTES_PER_REFUND)
    if (unspent.length > MAX_FROZEN_NOTES_PER_REFUND) {
      console.log(
        `[v4exit] unit ${unit.key}: ${unspent.length} refundable notes — this batch takes ${MAX_FROZEN_NOTES_PER_REFUND}`,
      )
    }
    return {
      batch: Math.floor(spent.filter(Boolean).length / MAX_FROZEN_NOTES_PER_REFUND),
      notes: slice.map((c) => c.note),
      nullifiers: slice.map((c) => c.nullifier.toString()),
    }
  }

  // Re-select an exact persisted nullifier set. A partial match would prove a different slice
  // under the original batch's key, so it fails rather than silently rebuilding something else.
  function selectPersistedBatch(unit, nullifiers) {
    const wanted = new Set(nullifiers)
    const picked = unit.candidates.filter((c) => wanted.has(c.nullifier.toString()))
    if (picked.length !== wanted.size) {
      throw new Error(
        `v4 exit: unit ${unit.key} rebuild names ${wanted.size} nullifier(s) but ${picked.length} matched its candidates`,
      )
    }
    return { notes: picked.map((c) => c.note), nullifiers: picked.map((c) => c.nullifier.toString()) }
  }

  // Encode one batch as a Pool.processWithdrawals call. The Pool is mandatory: a direct portal
  // call is forced to tip 0, leaving the executor's payout at zero, so it could never be picked
  // up. Reward floors are zeroed — the executor guards profitability with its own minPayout.
  async function buildBatchPayload(unit, batch, l1Recipient, notes, nullifiers) {
    const frozenRoot = await portal.getFreezeArchive()
    if (frozenRoot.equals(Fr.ZERO)) {
      throw new Error(
        "v4 exit: the frozen portal has not been frozen on L1 yet — freeze it " +
          "(relayer/harness owner path) before building the escape proof",
      )
    }

    console.log(
      `[v4exit] building L1-operation payload for unit ${unit.key} batch ${batch} (${notes.length} notes)…`,
    )
    // The builder resolves the freeze archive itself, once and without retry, but a demoted
    // chain lags — and a demoted chain is the migration condition. Retrying the whole call is
    // cheap: archive resolution precedes proving, so a retry never re-proves.
    let request
    for (let i = 0; ; i++) {
      try {
        request = await buildProcessRefundFrozenNotesRequest(
          { portal, node, signer: teeSigner, l2Token: token.address },
          {
            l1Recipient: EthAddress.fromString(l1Recipient),
            notesToRefund: notes,
            processorTip: 0n,
            resolveSpendMetadata: unit.resolver,
          },
        )
        break
      } catch (err) {
        if (i >= ARCHIVE_RESOLVE_ATTEMPTS - 1) throw err
        await new Promise((r) => setTimeout(r, ARCHIVE_RESOLVE_DELAY_MS))
      }
    }

    const [pool, payoutToken] = await Promise.all([portal.getPool(), portal.getUnderlying()])
    const calldata = encodeFunctionData({
      abi: PoolAbi,
      functionName: "processWithdrawals",
      args: [
        portal.address.toString(),
        exitSubsidyManager,
        [
          {
            processData: request.processData,
            subsidyContext: toRewardContextArgs(request.subsidyContext),
          },
        ],
        { perOp: 0n, batch: 0n },
      ],
    })

    const amount = notes.reduce((sum, n) => sum + n.amount.toBigInt(), 0n)
    return {
      unitKey: unit.key,
      batch,
      target: pool.toString(),
      payoutToken: payoutToken.toString(),
      calldata,
      nullifiers,
      amount: amount.toString(),
    }
  }

  // Prove every nonempty, un-landed unit for l1Recipient. Returns the aggregate
  // amount plus the first proven unit's material for the observability DTO.
  async function buildAllProofs(l1Recipient) {
    const all = await ensureUnits()
    let aggregate = 0n
    let first = null
    for (const unit of all) {
      if (unit.candidates.length === 0) continue
      // Check-before-reprove: a landed unit never re-proves (or re-submits).
      if (await unitLanded(unit)) {
        console.log(`[v4exit] unit ${unit.key} already landed — skipping prove`)
        continue
      }
      const material = await buildUnitProof(unit, l1Recipient)
      aggregate += material.amount
      if (!first) first = material
    }
    if (!first) {
      throw new Error("v4 exit: no un-landed notes to prove — nothing to exit this round")
    }
    // Observability shape matches the single-proof DTO: aggregate amount, first proof bytes.
    return { ...first, amount: aggregate }
  }

  return {
    accountAddress: account.getAddress().toString(),
    l2TokenAddress: token.address.toString(),

    async getBlockNumber() {
      return Number(await node.getBlockNumber())
    },

    async enumerateFrozenNotes() {
      console.log("[v4exit] enumerating exit units (withdraw simulation — may prompt auth)…")
      const all = await runEnumeration()
      const noteCount = all.reduce((sum, u) => sum + u.notes.length, 0)
      const totalAmount = all.reduce(
        (sum, u) => sum + u.notes.reduce((s, n) => s + n.amount.toBigInt(), 0n),
        0n,
      )
      console.log(`[v4exit] ${all.length} unit(s), ${noteCount} refundable note(s), total=${totalAmount}`)
      return { noteCount, totalAmount: totalAmount.toString() }
    },

    // Proves every un-landed unit for `l1Recipient` (the exit-proof leg / onProof).
    async buildProof(l1Recipient) {
      return buildAllProofs(l1Recipient)
    },

    // Batch-level landed evidence: ALL of this slice's nullifiers spent on L1. The per-unit
    // check cannot answer this — it is true only when every candidate is spent, which a
    // multi-batch unit only reaches after its last slice.
    async nullifiersSpent(nullifiers) {
      if (nullifiers.length === 0) return false
      const spent = await Promise.all(
        nullifiers.map((n) => portal.isRefundNullifierSpent(Fr.fromString(n))),
      )
      return spent.every(Boolean)
    },

    // The next L1-operation payload for a not-yet-landed batch, or null when none remain.
    //
    // One payload per call, because the caller broadcasts one operation per invocation —
    // eagerly proving every batch would burn v4 TEE work and single-use SIPA resolutions on
    // payloads that are then discarded.
    //
    // Batch sequencing is the CALLER's job, not this seam's: broadcast state is v5-side record
    // data this realm cannot see, and an in-flight batch's notes are still unspent, so a naive
    // "next unspent slice" would re-select the batch already in flight. `skipUnitKeys` names
    // units with a live operation; `rebuild` re-proves an exact persisted nullifier set rather
    // than re-slicing, so batch identity never depends on note-enumeration order being stable
    // across reboots.
    async nextExitPayload({ l1Recipient, skipUnitKeys = [], rebuild = null }) {
      if (!exitSubsidyManager) {
        throw new Error("v4 exit: no exitSubsidyManager configured — cannot build an L1 operation")
      }
      const all = await ensureUnits()

      if (rebuild) {
        const unit = all.find((u) => u.key === rebuild.unitKey)
        if (!unit) throw new Error(`v4 exit: rebuild names unknown unit ${rebuild.unitKey}`)
        const { notes, nullifiers } = selectPersistedBatch(unit, rebuild.nullifiers)
        return buildBatchPayload(unit, rebuild.batch, l1Recipient, notes, nullifiers)
      }

      const skip = new Set(skipUnitKeys)
      for (const unit of all) {
        if (unit.candidates.length === 0 || skip.has(unit.key)) continue
        const { batch, notes, nullifiers } = await selectFreshBatch(unit)
        if (notes.length === 0) continue // every candidate spent — this unit is done
        return buildBatchPayload(unit, batch, l1Recipient, notes, nullifiers)
      }
      return null
    },

    // True once EVERY nonempty unit's refund landed on L1 (per-unit first-candidate
    // spentness — candidate evidence survives landing; the refundable set does not).
    // Enumerates on a cold boot; false when there is nothing to migrate.
    async withdrawalLanded() {
      const all = await ensureUnits()
      const nonempty = all.filter((u) => u.candidates.length > 0)
      if (nonempty.length === 0) return false
      for (const unit of nonempty) {
        if (!(await unitLanded(unit))) return false
      }
      return true
    },

    // Per-unit outcomes for the wiring layer: which escrow rows exited and landed
    // (drives the migrated row flip), which were empty (skipped, row untouched).
    // Amounts are candidate sums (survive landing). The account unit reports under
    // the key "account".
    async unitOutcomes() {
      const all = await ensureUnits()
      return Promise.all(
        all.map(async (unit) => ({
          key: unit.key,
          kind: unit.kind,
          outcome: unit.candidates.length > 0 ? "exited" : "empty",
          amount: unit.candidates.reduce((s, c) => s + c.note.amount.toBigInt(), 0n).toString(),
          landed: await unitLanded(unit),
        })),
      )
    },

    // Submit each un-landed unit's escape-door proof to the frozen portal from the
    // stealth EOA (tip 0, recipient = the bound SIPA address). Uses each unit's warm
    // cache, or re-proves on a cold boot — landed checks run first (R11). Returns
    // the last submitted L1 tx hash, or null when every unit was already landed.
    async submitWithdrawal(l1Recipient) {
      const all = await ensureUnits()
      let lastTxHash = null
      for (const unit of all) {
        if (unit.candidates.length === 0) continue
        if (await unitLanded(unit)) {
          console.log(`[v4exit] unit ${unit.key} already landed — skipping submit`)
          continue
        }
        const material = await buildUnitProof(unit, l1Recipient)
        console.log(`[v4exit] submitting refundFrozenNotes for unit ${unit.key} (amount ${material.amount}, tip 0)…`)
        const { receipt } = await writePortal.refundFrozenNotes(
          EthAddress.fromString(l1Recipient),
          material.amount,
          0n,
          material.nullifiers,
          Buffer.from(material.proof),
          material.signature,
          { waitForReceipt: true },
        )
        lastTxHash = receipt?.transactionHash ?? receipt?.txHash ?? lastTxHash
      }
      return lastTxHash
    },
  }
}
