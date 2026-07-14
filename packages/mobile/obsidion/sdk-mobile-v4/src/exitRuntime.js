/**
 * Frozen-v4 exit runtime — the device-side implementation behind wallet-mobile's
 * MobileV4Prover. Boots the frozen v4 wallet/PXE against the v4 store, re-establishes
 * the account, and drives the refund-era frozen-notes escape:
 * enumerate (getRefundableFrozenNotes) → prove (buildFrozenNotesRefundProof with a
 * RemoteTeeSigner co-signature). L1 access is read-only (freeze archive + witnesses);
 * submission stays with the host.
 *
 * v4-origin on purpose (JS-with-.d.ts, like prover-mobile-v4): every @aztec/@obsidion/
 * @oxide import below resolves into generations/v4/node_modules via the Metro resolver.
 */
import { createLogger } from "@aztec/foundation/log"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Contract } from "@aztec/aztec.js/contracts"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { getPXEConfig } from "@aztec/pxe/config"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { OxidePortalContract } from "@oxide/l1-contracts"
import { RemoteTeeSigner } from "@oxide/oxide-client/remote_signer.js"
import { resolveArchive } from "@oxide/oxide-client/archive_ref.js"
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
} from "@obsidion/sdk-impl-v4"
import { NodeContractServiceStorage } from "@obsidion/contracts"
import { foundry, sepolia } from "viem/chains"

// The L1 client key is never used to sign here (reads only: freeze archive,
// TEE binding, refund witnesses) but createExtendedL1Client requires one.
const READ_ONLY_L1_KEY = "0x0000000000000000000000000000000000000000000000000000000000000001"

const ARCHIVE_RESOLVE_ATTEMPTS = 10
const ARCHIVE_RESOLVE_DELAY_MS = 3_000

/**
 * Cap-aware fork of oxide-client's getRefundableFrozenNotes. The stock helper
 * simulates withdraw(FULL balance), and the withdraw circuit asserts
 * amount <= TX_AMOUNT_CAP — a balance above the cap can never enumerate. Chunk
 * to min(balance, cap) and at most MAX_FROZEN_NOTES_PER_REFUND notes; the
 * refund itself is uncapped and spends whole notes, so a large balance exits
 * over multiple rounds.
 */
async function getRefundableFrozenNotesCapped(portal, contract, owner, resolveSpendMetadata) {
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
  const candidates = collectTokenEffects(contract.address, effects).nullifiedNotes
  console.log(`[v4exit] ${candidates.length} nullified-note candidates; filtering already-withdrawn…`)
  const withdrawn = await Promise.all(
    candidates.map(async (note, i) => {
      let step = "resolveSpendMetadata"
      try {
        const spendMeta = await resolveSpendMetadata(note)
        step = "computeNoteNullifier"
        const nullifier = await computeNoteNullifier(
          note.provenNoteHash,
          contract.address,
          spendMeta.masterNullifierHidingKey,
        )
        step = "portal.isRefundNullifierSpent"
        return await portal.isRefundNullifierSpent(nullifier)
      } catch (err) {
        console.error(`[v4exit] withdrawn-filter failed at ${step} (note ${i}):`, err?.stack ?? err)
        throw err
      }
    }),
  )
  const refundable = candidates.filter((_, i) => !withdrawn[i])
  if (refundable.length > MAX_FROZEN_NOTES_PER_REFUND) {
    console.log(
      `[v4exit] ${refundable.length} refundable notes — proving the first ${MAX_FROZEN_NOTES_PER_REFUND} this round`,
    )
    return refundable.slice(0, MAX_FROZEN_NOTES_PER_REFUND)
  }
  return refundable
}

export async function createV4ExitRuntime(args) {
  const node = createAztecNodeClient(args.nodeUrl)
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

  const chain = args.l1ChainId === sepolia.id ? sepolia : foundry
  const l1Client = createExtendedL1Client([args.l1RpcUrl], READ_ONLY_L1_KEY, chain)
  const portal = new OxidePortalContract(l1Client, args.portalAddress)

  // KTD2: the enclave co-signs for the portal it is registered against — bind
  // the manifest enclaveUrl to the FROZEN portal, cross-checked on-chain.
  console.log(`[v4exit] connecting RemoteTeeSigner at ${args.enclaveUrl} (portal ${args.portalAddress})…`)
  const teeSigner = await RemoteTeeSigner.connect(args.enclaveUrl, portal)
  console.log("[v4exit] RemoteTeeSigner connected")

  let cachedNotes = []

  return {
    accountAddress: account.getAddress().toString(),
    l2TokenAddress: token.address.toString(),

    async getBlockNumber() {
      return Number(await node.getBlockNumber())
    },

    async enumerateFrozenNotes() {
      console.log("[v4exit] getRefundableFrozenNotes (withdraw simulation — may prompt auth)…")
      cachedNotes = await getRefundableFrozenNotesCapped(
        portal,
        token,
        account.getAddress(),
        resolveSpendMetadata,
      )
      const totalAmount = cachedNotes.reduce((sum, n) => sum + n.amount.toBigInt(), 0n)
      return { noteCount: cachedNotes.length, totalAmount: totalAmount.toString() }
    },

    // Proves exactly the notes the last enumerateFrozenNotes returned.
    async buildProof(l1Recipient) {
      if (cachedNotes.length === 0) {
        throw new Error("v4 exit: no enumerated notes — call enumerateFrozenNotes first")
      }
      const frozenRoot = await portal.getFreezeArchive()
      console.log(`[v4exit] freeze archive root: ${frozenRoot.toString()}`)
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

      console.log(`[v4exit] archive resolved; building frozen-notes refund proof for ${cachedNotes.length} notes…`)
      const { proof, finalization } = await frozenNotesApi.buildFrozenNotesRefundProof(portal, {
        node,
        signer: teeSigner,
        l2Token: token.address,
        archive,
        l1Recipient: EthAddress.fromString(l1Recipient),
        notes: cachedNotes,
        processorTip: 0n,
        resolveSpendMetadata,
      })

      const amount = cachedNotes.reduce((sum, n) => sum + n.amount.toBigInt(), 0n)
      return {
        amount,
        proof: new Uint8Array(proof),
        nullifiers: finalization.nullifiers,
        signature: finalization.signature,
      }
    },
  }
}
