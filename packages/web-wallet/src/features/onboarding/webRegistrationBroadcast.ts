/**
 * D3a: publish a registration SIPA to relayers (registration-fee.md §Relayers). It rides the
 * one-shot `registration-broadcast` rail, so the tx that subscribes against the NameClaim also pays
 * for itself and spends the rail's only use.
 *
 * This is the account's first sponsored batch, so it is also where the account initializes: the
 * rail's `BY_ANY` leaf admits the setup call beside the broadcast, and folding it in here is what
 * leaves a registered wallet able to publish deposit addresses in the background — that refill
 * rides the registered rail and cannot assert a passkey of its own.
 *
 * The plain-SIPA analogue is `sipaGateway.broadcastSipa`; registration rides the same generic
 * `broadcast_sipa` — it is just one more intent (the registration record + its consent/domain/waiver
 * proofs) — and caches the fresh claim here so the subscribe leg can find it (it can't be recovered
 * from the `NameClaimed` log before registration).
 */
import { NO_FROM } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildSipaBroadcast,
  authorizeSponsoredBatch,
  claimFpcSponsoredFee,
  encodeRegistrationProofs,
  getSipaBroadcasterArtifact,
  ContractService,
  SIPABroadcasterContract,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import {
  canonicalGenerationStack,
  composeWireNameHash,
  NameClaimStore,
  type RegistrationBroadcaster,
  type RegistrationBroadcastPayload,
} from "@obsidion/front-core"

import { claimSponsorContext } from "./accountSetup"
import { RAIL_REGISTRATION_BROADCAST } from "./rails"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { getOxideTuple, requireTupleField } from "../../config/oxideTuple"
import type { WebWalletConfig } from "../../config/env"

export interface WebRegistrationBroadcasterDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  contractService: ContractService
  config: WebWalletConfig
  /** The bare tag being registered — names the cached NameClaim so the subscribe leg resolves it. */
  handle: string
}

/**
 * A {@link RegistrationBroadcaster} bound to this session's wallet + account. Returns after the
 * broadcast tx is submitted; the session machine treats a throw as resumable (the deposit address
 * stays valid and a later tick re-broadcasts), so this never swallows failures.
 */
export function createWebRegistrationBroadcaster(
  deps: WebRegistrationBroadcasterDeps,
): RegistrationBroadcaster {
  const { wallet, account, contractService, config, handle } = deps
  return async (payload: RegistrationBroadcastPayload) => {
    const tuple = await getOxideTuple(config)
    const address = account.getAddress()

    // Cache the fresh claim so `claimSponsorContext`'s subscribe leg finds it: the name is not yet
    // registered, so it cannot be recovered from the Registry's NameClaimed log.
    await NameClaimStore.get().put({
      address: address.toString(),
      handle,
      nameHash: composeWireNameHash(handle, requireTupleField(tuple, "ensDomain")),
      nonce: String(payload.domainAuth.nonce),
      deadline: String(payload.domainAuth.deadline),
      signature: payload.domainAuth.signature,
      // The signed terms ride the record so a later manual sweep prices the same floor.
      ...(payload.signedTerms.signature !== "0x"
        ? {
            terms: {
              fee: String(payload.signedTerms.fee),
              minDeposit: String(payload.signedTerms.minDeposit),
              nonce: String(payload.signedTerms.nonce),
              deadline: String(payload.signedTerms.deadline),
              signature: payload.signedTerms.signature,
            },
          }
        : {}),
    })

    const sponsor = await claimSponsorContext(
      { wallet, account, contractService },
      RAIL_REGISTRATION_BROADCAST,
    )
    const { fpcAddress, fpcArtifact, railId, policy, subscribe } = sponsor
    // Only the account's own passkey can enable itself, and the assertion has to be taken before
    // anything slow. The registration click is still the live gesture here: the claim ran on it,
    // and this broadcast is the same session's next step.
    let authorized: Awaited<ReturnType<typeof authorizeSponsoredBatch>> | undefined
    if (subscribe?.setupPubkey) {
      const authProvider = await getAuthService().getAuthProvider()
      if (!authProvider) throw new Error("wallet is locked — cannot initialize the account")
      authorized = await authorizeSponsoredBatch(
        wallet,
        contractService,
        sponsor,
        address,
        authProvider,
        [],
      )
    }

    // The PXE only simulates calls into contracts it holds an instance + artifact for, and at
    // onboarding nothing else has registered the broadcaster yet (the deposit-discovery mount does,
    // but only once the wallet is open). Upserts, so a repeat is free.
    const broadcasterAddress = AztecAddress.fromStringUnsafe(
      requireTupleField(tuple, "l2SipaBroadcaster"),
    )
    const artifact = await getSipaBroadcasterArtifact()
    const instance = await wallet.node.getContract(broadcasterAddress)
    if (!instance) throw new Error(`SIPABroadcaster instance not found at ${broadcasterAddress}`)
    const pxe = wallet.pxe as never as {
      registerContractClass: (a: unknown) => Promise<unknown>
      registerContract: (c: unknown) => Promise<unknown>
    }
    if (canonicalGenerationStack() === "v4") {
      await pxe.registerContract({ instance, artifact })
    } else {
      await pxe.registerContractClass(artifact)
      await pxe.registerContract(instance)
    }
    const broadcaster = SIPABroadcasterContract.at(broadcasterAddress, artifact, wallet as never)
    // The registration intent: intentData is the record encoding (`registrationData`), proofs are the
    // consent/domain/waiver the intent's `_execute` consumes. It publishes over the same tiered
    // `broadcast_sipa_*` entrypoints as a deposit, on whichever tier its payload fits.
    const broadcastCall = (
      await buildSipaBroadcast(broadcaster, {
        recipient: AztecAddress.fromStringUnsafe(payload.recipient),
        sharedSecretSalt: Fr.fromString(payload.sharedSecretSalt),
        implementation: EthAddress.fromString(payload.sipaArgs.implementation),
        recoveryAddress: EthAddress.fromString(payload.sipaArgs.recoveryAddress),
        depositPool: EthAddress.fromString(requireTupleField(tuple, "pool")),
        depositFeeStore: EthAddress.fromString(requireTupleField(tuple, "depositFeeStore")),
        resweepable: payload.sipaArgs.resweepable,
        intent: {
          intentHash: payload.sipaArgs.intentHash,
          intentData: payload.registrationData,
          proofs: encodeRegistrationProofs({
            consentSig: payload.consentSig,
            domainAuth: payload.domainAuth,
            signedTerms: payload.signedTerms,
          }),
        },
      }).request()
    ).calls[0]!

    const common = {
      fpcAddress,
      fpcArtifact,
      railId,
      policy,
      user: address,
      // The account call leads the batch when present: the setup has to be in place before the
      // broadcast the same tx pays for.
      innerCalls: [...(authorized ? [authorized.accountCall.call] : []), broadcastCall],
      classWitnesses: authorized ? [authorized.accountCall.classWitness] : [],
      intentHashes: authorized?.intentHashes,
      combinedAuthWitness: authorized?.combinedAuthWitness,
    }
    const txPayload = subscribe
      ? await buildClaimSubscribePayload({ ...common, gate: subscribe.gate })
      : await buildClaimSponsorPayload(common)

    // NO_FROM: eligibility is the entrypoint's subscription, not a user signature over the broadcast.
    // The event is public (no self-tagged note), but the subscribe leg reads this account's notes.
    await wallet.sendTx(txPayload, {
      from: NO_FROM,
      sendMessagesAs: address,
      additionalScopes: [address],
      fee: claimFpcSponsoredFee(policy, common.innerCalls),
    })
  }
}
