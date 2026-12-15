import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { parseUnits } from "viem"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import { RAIL_REGISTERED, nextOperationId } from "@obsidion/sdk"
import { TxInFlightError, trackSubmission, noteSubscribed } from "@obsidion/front-core/headless"
import { applicationHash, bindHash } from "@obsidion/card/fields"
import { deriveCardAuthKey } from "@obsidion/card/cardAuth"
import { vaultKeysPayload } from "@obsidion/card/vaultKeys"
import { newRevealKey } from "@obsidion/card/reveal"
import type { ApplyRequest, CardInfo, RevealedCard } from "@obsidion/card/types"
import { runOperation } from "../../operations/operations"
import { flowCancelled } from "../../operations/flowCancelled"
import { acceptance, normalizePhone, stubKycProof } from "../../card/kyc"
import type { CardKit } from "./cardKit"

/** Binds the card auth key to the account once per kit, with the passkey's signature. */
export async function ensureBound(kit: CardKit): Promise<void> {
  if (kit.bound.done) return
  const msk = await kit.session.auth.getSecretKey()
  if (!msk) throw new WalletError("account.locked", "no master secret for the card")
  const { pub } = await deriveCardAuthKey(msk)
  const hash = await bindHash(pub, kit.address)
  const authwit = await kit.account.account.getAuthProvider().createAuthWit(hash)
  // The account contract verifies this witness over `hash`; the card-api reads it as the proof.
  const proof = JSON.stringify({ hash: hash.toString(), witness: authwit.witness.map(String) })
  await kit.client.bind(pub, proof)
  kit.bound.done = true
}

export interface ApplyInput {
  email: string
  phone: string
}

/** Sends the application: binds the key, builds the stub KYC proof, and records the acceptance. */
export async function applyForCard(kit: CardKit, input: ApplyInput) {
  await ensureBound(kit)
  const phone = normalizePhone(input.phone)
  const email = input.email.trim()
  const { termsVersion } = kit.config
  const hash = await applicationHash(kit.address, email, phone, termsVersion)
  const request: ApplyRequest = {
    kycProof: stubKycProof(hash.toString()),
    phone,
    email,
    acceptedTerms: acceptance(termsVersion, kit.session.page.now()),
  }
  return kit.client.apply(request)
}

/** The Vault index the account uses now: the last one found on the node, else none. */
export async function currentVaultIndex(
  kit: CardKit,
  candidates?: readonly AztecAddress[],
): Promise<number | undefined> {
  return (await kit.vault.findVaults(candidates)).at(-1)?.index
}

/** The card the Card System issued and nobody registered yet. */
function unregistered(cards: readonly CardInfo[]): CardInfo | undefined {
  return [...cards].reverse().find((c) => c.status !== "cancelled" && !c.registered)
}

export type SetupStep = "vault" | "register" | "card"

/**
 * Sets the card up: deploys the Vault if the account has none, registers it with the Card System,
 * and adds the card with the Card System's co-signature, so it applies at once.
 */
export async function createCard(
  kit: CardKit,
  opts: { keep: boolean; candidates?: readonly AztecAddress[] },
  onStep: (step: SetupStep) => void = () => {},
) {
  const cards = await kit.client.cards()
  const card = unregistered(cards)
  if (!card) throw new WalletError("card.refused", "no card to set up")
  let index = await currentVaultIndex(kit, opts.candidates)
  if (index === undefined) {
    onStep("vault")
    index = 0
    await kit.vault.deploy(index)
  }
  onStep("register")
  const { instance } = await kit.vault.register(index)
  const secrets = await kit.vault.secrets(index)
  await kit.client.register({
    vault: instance.address.toString(),
    keys: vaultKeysPayload(secrets),
    // Each field as its hex string, so the Card System can rebuild the instance.
    instance: JSON.stringify({
      version: instance.version,
      address: instance.address.toString(),
      salt: instance.salt.toString(),
      deployer: instance.deployer.toString(),
      currentContractClassId: instance.currentContractClassId.toString(),
      originalContractClassId: instance.originalContractClassId.toString(),
      initializationHash: instance.initializationHash.toString(),
      immutablesHash: instance.immutablesHash.toString(),
      publicKeys: instance.publicKeys.toString(),
    }),
    keep: opts.keep,
  })
  onStep("card")
  await kit.vault.addCard(index, await kit.client.cardCosign(card.cardId))
  void bestEffort(
    "unknown",
    kit.session.notifications.report({
      id: `card:cardReady:${card.cardId}`,
      at: kit.session.page.now(),
      kind: "cardNotice",
      data: { notice: "cardReady", ref: card.cardId },
    }),
  )
}

/** Replaces the card at the provider, then adds the new card to the same Vault. */
export async function replaceCard(kit: CardKit, cardId: string) {
  const next = await kit.client.replace(cardId)
  const index = await currentVaultIndex(kit)
  if (index === undefined) throw new WalletError("card.noVault")
  await kit.vault.addCard(index, await kit.client.cardCosign(next.cardId))
  return next
}

/**
 * Funds the Vault with an L2 transfer of the user's Oxide token balance, on the wallet's existing
 * sponsored send path with its pool and enclave two-pass flow. The Vault is registered in the PXE
 * first, so the transfer can encrypt its note to the Vault's keys.
 */
export async function fundVault(kit: CardKit, amountDisplay: string) {
  const index = await currentVaultIndex(kit)
  if (index === undefined) throw new WalletError("card.noVault")
  const { instance } = await kit.vault.register(index)
  const { session, account: deps } = kit
  const operationId = nextOperationId("send")
  const sponsor = await session.page.sponsors.context({ ...deps, session }, RAIL_REGISTERED)
  const [token, resolveSpendMetadata] = await Promise.all([
    deps.tokenService.fetchTokenInformation(),
    deps.account.makeSpendMetadataResolver(),
  ])
  return runOperation(
    session,
    flowCancelled(session.page.platform),
    {
      operationId,
      flow: "card",
      summary: `$${amountDisplay} to your card vault`,
      kind: "send",
      payload: {
        networkId: deps.wallet.networkId.toLowerCase(),
        token: {
          address: token.address,
          name: token.name,
          symbol: token.symbol,
          decimals: token.decimals,
          logo: "",
        },
        amountAtomic: parseUnits(amountDisplay, token.decimals).toString(),
        to: instance.address.toString(),
      },
    },
    async (op) => {
      const submission = trackSubmission(session.page.prover.progress, operationId)
      try {
        const result = await deps.tokenService.sendTokenSponsored(
          instance.address,
          amountDisplay,
          sponsor,
          { resolveSpendMetadata, userAccount: deps.account, operationId, onTxHash: op.sent },
        )
        if (sponsor.subscribe)
          noteSubscribed({ session, account: deps.account }, sponsor.fpcAddress, sponsor.railId)
        return { txHash: result.txHash }
      } catch (err) {
        const inFlight = await submission.survived(deps.wallet.node)
        // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
        if (inFlight) throw new TxInFlightError(inFlight, err)
        throw err
      } finally {
        submission.stop()
      }
    },
    (r: { txHash: string }) => r.txHash,
  )
}

/** The fast withdrawal: the Card System co-signs the amount, then the user's transaction moves it. */
export async function withdrawFast(kit: CardKit, amountBase: bigint) {
  const index = await currentVaultIndex(kit)
  if (index === undefined) throw new WalletError("card.noVault")
  const cosign = await kit.client.withdrawCosign(amountBase)
  return kit.vault.withdraw(index, cosign)
}

/** The independent withdrawal's first step. It needs no Card System. */
export async function requestExit(kit: CardKit, amountBase: bigint) {
  const index = await currentVaultIndex(kit)
  if (index === undefined) throw new WalletError("card.noVault")
  return kit.vault.requestExit(index, amountBase)
}

/** The independent withdrawal's second step, after the delay. `payHint` is the request's amount. */
export async function completeExit(kit: CardKit, payHint: bigint) {
  const index = await currentVaultIndex(kit)
  if (index === undefined) throw new WalletError("card.noVault")
  return kit.vault.completeExit(index, payHint)
}

/** Sets the caps in token base units. The Vault applies them after its change delay. */
export async function saveCaps(kit: CardKit, perTxn: bigint, perDay: bigint) {
  const index = await currentVaultIndex(kit)
  if (index === undefined) throw new WalletError("card.noVault")
  return kit.vault.setCaps(index, perTxn, perDay)
}

/**
 * The card details, decrypted here. The key pair lives only in this call: the card-api relays
 * ciphertext, so Labs never holds the plaintext.
 */
export async function revealCard(kit: CardKit, cardId: string): Promise<RevealedCard> {
  const key = await newRevealKey()
  const { ciphertext } = await kit.client.reveal(cardId, key.publicHex)
  return key.decrypt(ciphertext)
}

/** Finds the Vaults of this account on a new device from the account secret alone. */
export async function recoverVaults(kit: CardKit, candidates?: readonly AztecAddress[]) {
  const found = await kit.vault.findVaults(candidates)
  for (const v of found) await kit.vault.register(v.index)
  return found.map((v) => ({ index: v.index, address: v.address.toString() }))
}
