import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { TxHash } from "@aztec-labs/stdlib/tx"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import {
  extractMetadata,
  extractRequiredNullifiers,
  extractTeeNotes,
  extractWithdrawalMessageHashes,
} from "@oxide/oxide-lib/da_extractors.js"
import { buildWithdrawalOperationDigest } from "@oxide/tee-enclave/digest.js"
import { k1NoteSignatureToRS } from "@oxide/tee-enclave/signer.js"
import { verifyEcdsa } from "@oxide/tee-enclave/libsecp256k1_signer.js"

import type { VerifiedWithdrawalInTx } from "@oxide/oxide-client/withdrawal_in_tx.js"

import { recoverBurnWithdrawals } from "../../../src/oxide/withdrawal/burnWithdrawals.js"
import { decodeWalletWithdrawalPayload } from "../../../src/oxide/withdrawal/plainWithdrawal.js"
import type { ObsidionWallet } from "../../../src/obsidion/ObsidionWallet.js"
import type { PaylinkService, PaylinkParams } from "../../../src/services/paylink/PaylinkService.js"
import { registerEscrow } from "../../../src/services/paylink/claim/paylinkVoucher.js"
import type { TokenService } from "../../../src/services/token/TokenService.js"
import type { OxideTokenSandbox } from "../oxide/oxideTokenSandbox.js"

export type L1ClaimTips = { proverTip: bigint }
export const ZERO_TIPS: L1ClaimTips = { proverTip: 0n }

export async function escrowInstance(
  paylinkService: PaylinkService,
  params: PaylinkParams,
): Promise<ContractInstanceWithAddress> {
  const { instance } = await paylinkService.reconstructPaylinkContract(params)
  return instance
}

export type L1ClaimWithdrawal = {
  executor: EthAddress
  recipient: EthAddress
  amount: bigint
  proverTip: bigint
  relayerTip: bigint
  messageHash: Fr
  signedByEnclave: boolean
}

type ClaimSandbox = Pick<
  OxideTokenSandbox,
  "wallet" | "node" | "portalDomain" | "localTeeSigner" | "contractService"
>

export async function readL1Claim(
  sandbox: ClaimSandbox,
  txHash: TxHash,
  owner: AztecAddress,
  wallet: Pick<ObsidionWallet, "getPrivateEvents"> = sandbox.wallet,
): Promise<L1ClaimWithdrawal[]> {
  const { node, portalDomain: portal } = sandbox
  const withdrawals = await recoverBurnWithdrawals({ wallet, node, portal, owner, txHash })
  return describeWithdrawals(sandbox, txHash, withdrawals)
}

export async function readEscrowL1Claim(
  sandbox: ClaimSandbox,
  txHash: TxHash,
  params: PaylinkParams,
  wallet: ObsidionWallet = sandbox.wallet,
): Promise<L1ClaimWithdrawal[]> {
  const { contractService } = sandbox
  const { instance } = await registerEscrow({ wallet, contractService }, params)
  return readL1Claim(sandbox, txHash, instance.address, wallet)
}

async function describeWithdrawals(
  sandbox: ClaimSandbox,
  txHash: TxHash,
  withdrawals: VerifiedWithdrawalInTx[],
): Promise<L1ClaimWithdrawal[]> {
  const { node, portalDomain: portal } = sandbox
  const token = portal.l2Token
  const indexed = await node.getTxEffect(txHash)
  if (!indexed) throw new Error(`tx effect not indexed for ${txHash}`)
  const effect = indexed.data
  const [metadata, requiredNullifiers, siloedNoteHashes, withdrawalMessageHashes] =
    await Promise.all([
      extractMetadata(effect, token),
      extractRequiredNullifiers(effect, token),
      extractTeeNotes(effect, token),
      extractWithdrawalMessageHashes(effect, token),
    ])
  const { x, y } = sandbox.localTeeSigner.publicKey
  const pub = Buffer.concat([Buffer.from([0x04]), x.toBuffer(), y.toBuffer()])
  return Promise.all(
    withdrawals.map(async ({ finalizationData: data, messageHash }) => {
      const digest = await buildWithdrawalOperationDigest({
        anchorBlockHash: metadata.anchorBlockHash,
        tokenAddress: token,
        l1Portal: portal.l1Portal,
        teeRegistry: portal.teeRegistry,
        requiredNullifiers,
        siloedNoteHashes,
        withdrawalMessageHashes,
        messageHash,
      })
      const { r, s } = k1NoteSignatureToRS(data.withdrawalSignature)
      const nonZero = !(r.toBuffer().every((b) => b === 0) && s.toBuffer().every((b) => b === 0))
      const signedByEnclave =
        nonZero && verifyEcdsa(Buffer.concat([r.toBuffer(), s.toBuffer()]), digest.toBuffer(), pub)
      const { recipient, relayerTip } = decodeWalletWithdrawalPayload(data.userPayload)
      return {
        executor: data.executor,
        recipient,
        amount: data.amount,
        proverTip: data.proverTip,
        relayerTip,
        messageHash,
        signedByEnclave,
      }
    }),
  )
}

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

export async function escrowBalance(
  tokenService: TokenService,
  escrow: AztecAddress,
  from: AztecAddress,
): Promise<bigint> {
  const token = await tokenService.getTokenContract()
  const { result } = await token.methods.balance_of!(escrow).simulate({
    from,
    additionalScopes: [escrow],
  })
  return BigInt(result.toString())
}
