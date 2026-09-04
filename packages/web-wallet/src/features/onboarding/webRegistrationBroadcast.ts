/**
 * D3a: publish a registration SIPA to relayers (registration-fee.md §Relayers). It rides the same
 * ClaimFPC-sponsored rail as a plain self-broadcast — one tx that, first-ever on a fresh account, also
 * initializes and subscribes it against the NameClaim, so the broadcast pays for itself.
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
  buildAccountBatchCall,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildSipaBroadcast,
  claimFpcSponsoredFee,
  computeIntentsOnlySignatureHash,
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
import { RAIL_REGISTERED } from "./rails"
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

    const { fpcAddress, fpcArtifact, railId, policy, subscribe } = await claimSponsorContext(
      { wallet, account, contractService },
      RAIL_REGISTERED,
    )

    // First-ever broadcast on an uninitialized account folds its setup call; later ones ride sponsor.
    const setup = subscribe?.setupPubkey
      ? await buildSetupLeg(wallet, contractService, account, subscribe.setupPubkey)
      : undefined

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
    // consent/domain/waiver the intent's `_execute` consumes. It publishes over the one generic
    // `broadcast_sipa`, exactly like a deposit.
    const broadcastCall = (
      await buildSipaBroadcast(broadcaster, {
        recipient: AztecAddress.fromStringUnsafe(payload.recipient),
        sharedSecretSalt: Fr.fromString(payload.sharedSecretSalt),
        implementation: EthAddress.fromString(payload.sipaArgs.implementation),
        recoveryAddress: EthAddress.fromString(payload.sipaArgs.recoveryAddress),
        depositPool: EthAddress.fromString(payload.sipaArgs.depositPool),
        depositFeeStore: EthAddress.fromString(payload.sipaArgs.depositFeeStore),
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
      innerCalls: [...(setup ? [setup.call] : []), broadcastCall],
      classWitnesses: setup ? [setup.classWitness] : [],
      combinedAuthWitness: setup?.authWitness,
    }
    const txPayload = subscribe
      ? await buildClaimSubscribePayload({ ...common, gate: subscribe.gate })
      : await buildClaimSponsorPayload(common)

    // NO_FROM: eligibility is the entrypoint's subscription, not a user signature over the broadcast.
    // The event is public (no self-tagged note), but the subscribe/setup legs read this account's notes.
    await wallet.sendTx(txPayload, {
      from: NO_FROM,
      sendMessagesAs: address,
      additionalScopes: [address],
      fee: claimFpcSponsoredFee(policy, common.innerCalls),
    })
  }
}

/** The account's `entrypoint_setup_intents_only` leg — its passkey authorizes its own init, over the
 *  empty intents-only hash (no execution intents ride the broadcast batch). Mirror of the gateway's. */
async function buildSetupLeg(
  wallet: ObsidionWallet,
  contractService: ContractService,
  account: ObsidionAccount,
  setupPubkey: { x: number[]; y: number[] },
) {
  const authProvider = await getAuthService().getAuthProvider()
  if (!authProvider) throw new Error("wallet is locked — cannot set the account up")
  const { call, classWitness } = await buildAccountBatchCall(
    wallet,
    contractService,
    account.getAddress(),
    [],
    setupPubkey,
  )
  return {
    call,
    classWitness,
    authWitness: await authProvider.createAuthWit(await computeIntentsOnlySignatureHash([])),
  }
}
