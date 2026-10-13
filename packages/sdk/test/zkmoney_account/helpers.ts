/**
 * Loads the `ZkMoneyAccount` class from its compiled artifact and drives it through the test wallet.
 * The class has no global contract name, so the wallet and the `ContractService` are handed the
 * artifact here.
 */
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { Fr } from "@aztec/aztec.js/fields"
import { Contract } from "@aztec/aztec.js/contracts"
import { createAztecNodeClient, type AztecNode } from "@aztec/aztec.js/node"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { createPXE, getPXEConfig, type PXE } from "@aztec/pxe/server"
import { loadContractArtifact, type ContractArtifact } from "@aztec/stdlib/abi"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import type { ExecutionPayload, MinedTxReceipt } from "@aztec/stdlib/tx"
import {
  ContractService,
  NodeContractServiceStorage,
  Network,
  getSponsoredFPCInstance,
} from "../../src/index.js"
import { ObsidionWalletTest, type ProvenTx } from "../../src/obsidion/ObsidionWalletTest.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { alphaKeyCommitment } from "../../src/obsidion/alpha/account/alphaKeyCommitment.js"
import {
  computeIntentsOnlyAuthWitHash,
  padIntentHashes,
} from "../../src/feePaymentMethod/sponsoredCall.js"
import { SANDBOX_URL } from "../utils/constants.js"
import { SoftwareWebauthnKey } from "../utils/softwareWebauthn.js"
import { SIGNER_OP_ADD, SIGNER_OP_REMOVE, signerChangeAuthWitHash } from "./signerChange.js"

export {
  SIGNER_OP_ADD,
  SIGNER_OP_REMOVE,
  signerChangeAuthWitHash,
  signerChangeHash,
} from "./signerChange.js"

const ARTIFACT_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../..",
  "contracts/src/artifacts/target/zkmoney_account/zkmoney_account-ZkMoneyAccount.json",
)

let artifact: ContractArtifact | undefined

export function zkMoneyAccountArtifact(): ContractArtifact {
  if (artifact) return artifact
  let json: string
  try {
    json = readFileSync(ARTIFACT_PATH, "utf8")
  } catch {
    throw new Error(
      `No compiled ZkMoneyAccount at ${ARTIFACT_PATH}. ` +
        "Build it with: pnpm build-contracts -c zkmoney_account",
    )
  }
  artifact = loadContractArtifact(JSON.parse(json) as NoirCompiledContract)
  return artifact
}

/** The test wallet, creating `ZkMoneyAccount` instances. */
export class ZkMoneyAccountWallet extends ObsidionWalletTest {
  protected override async getAccountArtifact(): Promise<ContractArtifact> {
    return zkMoneyAccountArtifact()
  }
}

/**
 * Account registration goes through the `ContractService` singleton, so it must own the PXE under
 * test. No bundled artifact compiles to the ZkMoneyAccount class, so the service resolves that
 * class from the local artifact. Returns the call that puts the previous singleton back.
 */
export function pointContractServiceAt(node: AztecNode, pxe: PXE): () => void {
  let previous: ContractService | undefined
  try {
    previous = ContractService.getInstance()
  } catch {
    previous = undefined
  }
  ContractService.resetInstance()
  ContractService.getInstance(
    new NodeContractServiceStorage(Network.SANDBOX),
    node,
    pxe,
    Network.SANDBOX,
    {
      source: "local-ledger",
      oxideEnvProfile: null,
      resolveClassArtifact: async () => zkMoneyAccountArtifact(),
    },
  )
  return () => {
    ContractService.resetInstance()
    if (previous) ContractService.adoptInstance(previous)
  }
}

export interface ZkMoneyHarness {
  node: AztecNode
  wallet: ZkMoneyAccountWallet
  /** A Schnorr account with no tie to the accounts under test. */
  caller: AztecAddress
  restoreContractService: () => void
}

/** A wallet on its own PXE, proof generation off, with the `ContractService` pointed at it. */
export async function setupZkMoney(label: string): Promise<ZkMoneyHarness> {
  const node = createAztecNodeClient(SANDBOX_URL)
  const pxeConfig = Object.assign(getPXEConfig(), {
    proverEnabled: false,
    autoSync: false,
    dataDirectory: `pxe-zkmoney-${label}-${Date.now()}`,
  })
  const pxe = await createPXE(node, pxeConfig, { loggers: {} })
  await pxe.registerContractClass(SponsoredFPCContractArtifact)
  await pxe.registerContract(await getSponsoredFPCInstance())

  const wallet = new ZkMoneyAccountWallet(pxe, node)
  const restoreContractService = pointContractServiceAt(node, pxe)
  const caller = await wallet.createSchnorrAccount(
    Fr.random(),
    Fr.random(),
    undefined,
    "schnorr_initializerless",
  )
  return { node, wallet, caller: caller.address, restoreContractService }
}

/** An account of the wallet's class whose original key is `original`, registered in its PXE. */
export async function createAccount(
  wallet: ObsidionWalletTest,
  original: SoftwareWebauthnKey,
  secret: Fr = Fr.random(),
): Promise<ObsidionAccount> {
  const account = await wallet.createObsidionAccount(secret, original.provider())
  // `createObsidionAccount` starts the registration and neither awaits it nor surfaces its failure.
  await ContractService.getInstance().registerUserAccount(
    await account.getContractInstance(),
    secret,
  )
  return account
}

/**
 * Builds a sponsored transaction without sending it. The fee ceiling is priced off the latest
 * block, so the transaction is still includable when it is sent some blocks later.
 */
export async function build(
  wallet: ObsidionWalletTest,
  payload: ExecutionPayload,
  from: AztecAddress,
  additionalScopes: AztecAddress[] = [],
): Promise<ProvenTx> {
  const gasSettings = (await wallet.getDefaultSendOptions(from)).fee?.gasSettings
  return wallet.proveTx(payload, { from, additionalScopes, fee: { gasSettings } })
}

/** Sends a built transaction and waits for its block. */
export async function land(tx: ProvenTx): Promise<MinedTxReceipt> {
  const receipt = await tx.send()
  if (!receipt.isMined()) throw new Error(`Transaction ${receipt.txHash} was ${receipt.status}`)
  return receipt
}

/**
 * A cheap protocol call. Sent from an alpha-style account, extra auth witnesses move it onto
 * `entrypoint_with_intent`.
 */
export async function cheapCallPayload(
  wallet: ObsidionWalletTest,
  authWitnesses: AuthWitness[] = [],
): Promise<ExecutionPayload> {
  const { feeJuice } = await wallet.node.getProtocolContractAddresses()
  return FeeJuiceContract.at(feeJuice, wallet)
    .methods.check_balance(0n)
    .with({ authWitnesses })
    .request()
}

export async function buildCheapCall(
  wallet: ObsidionWalletTest,
  from: AztecAddress,
  authWitnesses: AuthWitness[] = [],
): Promise<ProvenTx> {
  return build(wallet, await cheapCallPayload(wallet, authWitnesses), from)
}

/** An intent the account is asked to store; nothing consumes it. */
export function unusedIntent(): AuthWitness {
  return new AuthWitness(Fr.random(), [])
}

function zkMoneyAccountAt(h: ZkMoneyHarness, account: AztecAddress): Contract {
  return Contract.at(account, zkMoneyAccountArtifact(), h.wallet)
}

function keyCommitment(key: SoftwareWebauthnKey): Promise<Fr> {
  return alphaKeyCommitment(key.pubkeyHex)
}

/**
 * `authorize_intents` for a fresh intent batch, with the inner witness signed by `signer`. Sent by
 * the unrelated caller, so the account's own entrypoint does not run.
 */
export async function buildAuthorizeIntents(
  h: ZkMoneyHarness,
  account: AztecAddress,
  signer: SoftwareWebauthnKey,
): Promise<ProvenTx> {
  const intents = padIntentHashes([Fr.random()])
  const witness = await signer
    .provider()
    .createAuthWit(
      await computeIntentsOnlyAuthWitHash(account, await h.wallet.getChainInfo(), intents),
    )
  const payload = await zkMoneyAccountAt(h, account).methods.authorize_intents!(intents)
    .with({ authWitnesses: [witness] })
    .request()
  return build(h.wallet, payload, h.caller, [account])
}

/** `signer`'s signature over the change `op` on `key` for `account`. */
export async function signerChangeWitness(
  h: ZkMoneyHarness,
  account: AztecAddress,
  op: Fr,
  key: SoftwareWebauthnKey,
  signer: SoftwareWebauthnKey,
): Promise<AuthWitness> {
  const hash = await signerChangeAuthWitHash(
    account,
    await h.wallet.getChainInfo(),
    op,
    await keyCommitment(key),
  )
  return signer.provider().createAuthWit(hash)
}

export async function addSignerPayload(
  h: ZkMoneyHarness,
  account: AztecAddress,
  key: SoftwareWebauthnKey,
  witness: AuthWitness,
): Promise<ExecutionPayload> {
  return zkMoneyAccountAt(h, account).methods.add_signer!([...key.pubkeyX], [...key.pubkeyY])
    .with({ authWitnesses: [witness] })
    .request()
}

export async function removeSignerPayload(
  h: ZkMoneyHarness,
  account: AztecAddress,
  key: SoftwareWebauthnKey,
  witness: AuthWitness,
): Promise<ExecutionPayload> {
  return zkMoneyAccountAt(h, account).methods.remove_signer!(await keyCommitment(key))
    .with({ authWitnesses: [witness] })
    .request()
}

/**
 * Signer management is sent by the unrelated caller: the functions are not gated on the caller, and
 * the account's own entrypoint would store an intents note keyed by the inner witness. The account
 * is in scope for its nullifier key and its notes.
 */
export async function buildAddSigner(
  h: ZkMoneyHarness,
  account: AztecAddress,
  key: SoftwareWebauthnKey,
  witness: AuthWitness,
): Promise<ProvenTx> {
  return build(h.wallet, await addSignerPayload(h, account, key, witness), h.caller, [account])
}

export async function buildRemoveSigner(
  h: ZkMoneyHarness,
  account: AztecAddress,
  key: SoftwareWebauthnKey,
  witness: AuthWitness,
): Promise<ProvenTx> {
  return build(h.wallet, await removeSignerPayload(h, account, key, witness), h.caller, [account])
}

/** Adds `key`, authorized by `original`, and waits for the block. */
export async function addSigner(
  h: ZkMoneyHarness,
  account: AztecAddress,
  key: SoftwareWebauthnKey,
  original: SoftwareWebauthnKey,
): Promise<MinedTxReceipt> {
  const witness = await signerChangeWitness(h, account, SIGNER_OP_ADD, key, original)
  return land(await buildAddSigner(h, account, key, witness))
}

/** Removes `key`, authorized by `original`, and waits for the block. */
export async function removeSigner(
  h: ZkMoneyHarness,
  account: AztecAddress,
  key: SoftwareWebauthnKey,
  original: SoftwareWebauthnKey,
): Promise<MinedTxReceipt> {
  const witness = await signerChangeWitness(h, account, SIGNER_OP_REMOVE, key, original)
  return land(await buildRemoveSigner(h, account, key, witness))
}
