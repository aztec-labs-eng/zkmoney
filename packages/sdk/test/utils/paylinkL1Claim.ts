/**
 * Test-side submit path for `claim_to_l1` on a paylink escrow, plus the assertion that the
 * resulting burn published a withdrawal the enclave actually signed. The SDK grows no public
 * method for this in step 1, so the suite builds the `outerCall` TEE operation itself, mirroring
 * `buildOxideTokenTeeCall` in `test/alpha_account/helpers.ts`.
 */
import { NO_WAIT, type ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import type { EthAddress } from "@aztec/aztec.js/addresses"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { type AztecNode, waitForTx } from "@aztec/aztec.js/node"
import { TxHash } from "@aztec/stdlib/tx"
import type { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import type { ContractName } from "@obsidion/contracts"
import {
  extractRequiredNullifiers,
  extractTeeNotes,
  extractWithdrawalMessageHashes,
} from "@oxide/oxide-lib/da_extractors.js"
import { fetchPublishedWithdrawals } from "@oxide/oxide-client/published_withdrawal.js"
import { buildWithdrawalOperationDigest } from "@oxide/tee-enclave/digest.js"
import { k1NoteSignatureToRS, type LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import { verifyEcdsa } from "@oxide/tee-enclave/libsecp256k1_signer.js"
import type { K1NoteSignature } from "@oxide/oxide-lib/types.js"

import type { OxideTokenContract } from "../../src/index.js"
import type { PaylinkService, PaylinkParams } from "../../src/services/PaylinkService.js"
import type { TokenService } from "../../src/services/TokenService.js"
import { reconstructPaylinkPublicKeys } from "../../src/services/paylink/paylinkKeys.js"
import { makePaylinkSpendMetadataResolver } from "../../src/services/paylink/paylinkSpendMetadata.js"
import { buildOxideTokenTeeCall, type OxideTokenTeeTestContext } from "../alpha_account/helpers.js"
import type { OxideTokenSandbox } from "./oxideTokenSandbox.js"

export type L1ClaimTips = { processorTip: bigint; proverTip: bigint }
export const ZERO_TIPS: L1ClaimTips = { processorTip: 0n, proverTip: 0n }

/** Rebuild the escrow in the claimer's PXE and hand back what the claim needs. */
export async function reconstructEscrowForClaim(
  paylinkService: PaylinkService,
  paylinkType: ContractName,
  params: PaylinkParams,
) {
  const publicKeys = await reconstructPaylinkPublicKeys(params.secret, params.taggingPublicKey)
  const { contract, instance } = await paylinkService.reconstructPaylinkContract(
    paylinkType,
    params.secret,
    params.initHash,
    publicKeys,
  )
  const resolveSpendMetadata = makePaylinkSpendMetadataResolver(
    instance,
    new TxHash(Fr.fromString(params.txHash)),
    { secretKey: params.secret, publicKeys },
  )
  return { escrow: contract, instance, resolveSpendMetadata }
}

/**
 * Submit an already-built `claim_to_l1` interaction from `claimer` through the TEE operation
 * pipeline and wait for it to mine. Returns the burn tx hash.
 */
export async function submitEscrowOuterCall(args: {
  sandbox: OxideTokenSandbox
  claimerWallet: OxideTokenTeeTestContext["wallet"]
  claimerTokenService: TokenService
  claimer: AztecAddress
  instance: ContractInstanceWithAddress
  interaction: ContractFunctionInteraction
  resolveSpendMetadata: ReturnType<typeof makePaylinkSpendMetadataResolver>
}): Promise<TxHash> {
  const ctx: OxideTokenTeeTestContext = {
    wallet: args.claimerWallet,
    tokenContract:
      (await args.claimerTokenService.getTokenContract()) as unknown as OxideTokenContract,
    teeSigner: args.sandbox.teeSigner,
    paymentMethod: args.sandbox.sponsoredFeePaymentMethod,
  }
  const { batchCall, sendOptions } = await buildOxideTokenTeeCall(
    ctx,
    args.claimer,
    {
      kind: "outerCall",
      interaction: args.interaction,
      additionalScopes: [args.instance.address],
    },
    args.resolveSpendMetadata,
  )
  const result = await batchCall.send({
    ...sendOptions,
    additionalScopes: [...(sendOptions.additionalScopes ?? []), args.instance.address],
    wait: NO_WAIT,
  } as any)
  const txHash: TxHash = (result as any).txHash
  if (!txHash) throw new Error("send returned no txHash")
  await waitForTx(args.claimerWallet.node, txHash)
  return txHash
}

export type PublishedL1Claim = {
  l1Recipient: EthAddress
  amount: bigint
  processorTip: bigint
  proverTip: bigint
  signature: K1NoteSignature
  /** True when the published signature verifies against the enclave key over the rebuilt operation digest. */
  signedByEnclave: boolean
}

/**
 * Read the withdrawal a burn tx published and check it is the one the enclave signed: rebuild the
 * operation digest from the DA logs (anchor block hash, required nullifiers, TEE notes, withdrawal
 * message hashes) and verify the log's r/s pair against the sandbox enclave public key. This is
 * the attestation the enclave re-checks at finalization, so a zeroed or wrong-digest signature
 * fails here instead of on production.
 */
export async function readPublishedL1Claim(
  node: AztecNode,
  txHash: TxHash,
  token: AztecAddress,
  teeSigner: LocalTeeSigner,
): Promise<PublishedL1Claim[]> {
  const indexed = await node.getTxEffect(txHash)
  if (!indexed) throw new Error(`tx effect not indexed for ${txHash}`)
  const effect = indexed.data
  const { withdrawals, anchorBlockHash } = await fetchPublishedWithdrawals(node, txHash, token)
  const [requiredNullifiers, siloedNoteHashes, withdrawalMessageHashes] = await Promise.all([
    extractRequiredNullifiers(effect, token),
    extractTeeNotes(effect, token),
    extractWithdrawalMessageHashes(effect, token),
  ])
  if (withdrawals.length !== withdrawalMessageHashes.length) {
    throw new Error(
      `published ${withdrawals.length} withdrawal(s) but ${withdrawalMessageHashes.length} message hash(es)`,
    )
  }
  const pub = Buffer.concat([
    Buffer.from([0x04]),
    teeSigner.publicKey.x.toBuffer(),
    teeSigner.publicKey.y.toBuffer(),
  ])
  return Promise.all(
    withdrawals.map(async (w, i) => {
      const digest = await buildWithdrawalOperationDigest({
        anchorBlockHash,
        tokenAddress: token,
        requiredNullifiers,
        siloedNoteHashes,
        withdrawalMessageHashes,
        messageHash: withdrawalMessageHashes[i]!,
      })
      const { r, s } = k1NoteSignatureToRS(w.signature)
      const nonZero = !(r.toBuffer().every((b) => b === 0) && s.toBuffer().every((b) => b === 0))
      const signedByEnclave =
        nonZero && verifyEcdsa(Buffer.concat([r.toBuffer(), s.toBuffer()]), digest.toBuffer(), pub)
      return { ...w, signedByEnclave }
    }),
  )
}

/**
 * Poll until `account`'s private balance equals `expected`. The sender's PXE discovers its change
 * note and marks the spent note lazily on the next simulation, so a deposit issued straight after
 * the previous one can otherwise see a stale note set ("Balance too low" / "Existing nullifier").
 */
export async function waitForBalance(
  tokenService: TokenService,
  account: Parameters<TokenService["getBalance"]>[0],
  expected: bigint,
  attempts = 30,
): Promise<void> {
  for (let i = 0; i < attempts; i++) {
    if ((await tokenService.getBalance(account)) === expected) return
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new Error(`balance did not reach ${expected} after ${attempts} attempts`)
}

/** Private balance of the escrow as seen from the claimer's PXE (escrow keys are in scope there). */
export async function escrowBalance(
  tokenService: TokenService,
  escrow: AztecAddress,
  from: AztecAddress,
): Promise<bigint> {
  const token = await tokenService.getTokenContract()
  const result = await token.methods.balance_of!(escrow).simulate({
    from,
    additionalScopes: [escrow],
  } as any)
  return BigInt((result as any).result?.toString?.() ?? (result as any).toString())
}
