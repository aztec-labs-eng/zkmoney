/**
 * D3a: publish a registration SIPA to relayers (registration-fee.md §Relayers). It rides the
 * one-shot `registration-broadcast` rail, so the tx that subscribes against the NameClaim also pays
 * for itself and spends the rail's only use.
 *
 * The batch carries no account call and needs no signature: the account has no setup step, and
 * the subscribe leg's eligibility is the NameClaim.
 *
 * The plain-SIPA analogue is `sipaGateway.broadcastSipa`. Registration takes the tiered
 * `broadcast_l1_operation_*` rather than `broadcast_sipa`: its consent/domain/waiver proofs push the
 * deploy-and-sweep bundle past that entrypoint's fixed calldata array, and nobody discovers a
 * registration by note. The fresh claim is cached here so the subscribe leg can find it (it can't be
 * recovered from the `NameClaimed` log before registration).
 */
import { NO_FROM } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildRegistrationBroadcast,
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

import type { Address } from "viem"

import { claimSponsorContext } from "./claimSponsorship"
import { RAIL_REGISTRATION_BROADCAST } from "./rails"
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
    // consent/domain/waiver the intent's `_execute` consumes. A registration SIPA is only ever
    // deployed by its own sweep, and it is not resweepable, so the operation always deploys.
    const broadcastCall = (
      await buildRegistrationBroadcast(
        broadcaster,
        {
          sipa: payload.sipaAddress,
          sipaFactory: requireTupleField(tuple, "sipaFactory") as Address,
          deployArgs: payload.sipaArgs,
          token: requireTupleField(tuple, "token") as Address,
          chainId: BigInt(config.l1ChainId),
          operationExecutor: requireTupleField(tuple, "operationExecutor") as Address,
          depositSubsidyManager: tuple.subsidyManager as Address | undefined,
        },
        {
          intentData: payload.registrationData,
          proofs: encodeRegistrationProofs({
            consentSig: payload.consentSig,
            bootstrap: payload.bootstrap,
            domainAuth: payload.domainAuth,
            signedTerms: payload.signedTerms,
            r1Install: payload.r1Install,
          }),
        },
      ).request()
    ).calls[0]!

    const common = {
      fpcAddress,
      fpcArtifact,
      railId,
      policy,
      user: address,
      innerCalls: [broadcastCall],
      classWitnesses: [],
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
