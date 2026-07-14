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
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Contract } from "@aztec/aztec.js/contracts"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { getPXEConfig } from "@aztec/pxe/config"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { OxidePortalContract } from "@oxide/l1-contracts"
import { RemoteTeeSigner } from "@oxide/oxide-client/remote_signer.js"
import { resolveArchive } from "@oxide/oxide-client/archive_ref.js"
import * as frozenNotesApi from "@oxide/oxide-client/frozen_notes.js"
import {
  ObsidionWallet,
  ObsidionAlphaTestWallet,
  ContractService,
  DEFAULT_CONTRACTS,
} from "@obsidion/sdk-impl-v4"
import { foundry, sepolia } from "viem/chains"

// The L1 client key is never used to sign here (reads only: freeze archive,
// TEE binding, refund witnesses) but createExtendedL1Client requires one.
const READ_ONLY_L1_KEY = "0x0000000000000000000000000000000000000000000000000000000000000001"

const ARCHIVE_RESOLVE_ATTEMPTS = 10
const ARCHIVE_RESOLVE_DELAY_MS = 3_000

export async function createV4ExitRuntime(args) {
  const node = createAztecNodeClient(args.nodeUrl)
  const pxeConfig = Object.assign(getPXEConfig(), {
    proverEnabled: true,
    dataDirectory: args.dataDirectory,
    l1ChainId: args.l1ChainId,
  })
  const WalletClass = args.isTestAccount ? ObsidionAlphaTestWallet : ObsidionWallet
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
  const contractService = ContractService.getInstance(
    args.contractStorage,
    node,
    wallet.pxe,
    args.network,
    args.contractOptions,
    args.contractOptions?.addressRegistryURL,
    args.contractOptions?.artifactRegistryURL,
  )

  const account = await wallet.createObsidionAccount(Fr.fromString(args.secretKey), args.authProvider)
  const resolveSpendMetadata = await account.makeSpendMetadataResolver()

  const tokenAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.assertedToken)
  if (!tokenAddress) {
    throw new Error("v4 exit: frozen address registry has no assertedToken address")
  }
  const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.assertedToken)
  const token = await Contract.at(tokenAddress, tokenArtifact, wallet)

  const chain = args.l1ChainId === sepolia.id ? sepolia : foundry
  const l1Client = createExtendedL1Client([args.l1RpcUrl], READ_ONLY_L1_KEY, chain)
  const portal = new OxidePortalContract(l1Client, args.portalAddress)

  // KTD2: the enclave co-signs for the portal it is registered against — bind
  // the manifest enclaveUrl to the FROZEN portal, cross-checked on-chain.
  const teeSigner = await RemoteTeeSigner.connect(args.enclaveUrl, portal)

  let cachedNotes = []

  return {
    accountAddress: account.getAddress().toString(),
    l2TokenAddress: token.address.toString(),

    async getBlockNumber() {
      return Number(await node.getBlockNumber())
    },

    async enumerateFrozenNotes() {
      cachedNotes = await frozenNotesApi.getRefundableFrozenNotes(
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
