import { buildRegistrationSweepCall, type SipaSweepCall } from "@obsidion/sdk"
import type { Address } from "viem"
import type { RegistrationBroadcastPayload } from "./oxideRegistration"

export interface RegistrationSweepManifest {
  sipaFactory: Address
  token: Address
  multicall3?: Address
}

export function buildRegistrationSelfSweepCall(
  payload: Pick<
    RegistrationBroadcastPayload,
    | "sipaAddress"
    | "sipaArgs"
    | "registrationData"
    | "consentSig"
    | "bootstrap"
    | "domainAuth"
    | "signedTerms"
    | "r1Install"
  >,
  params: { deployed: boolean; relayer: Address; manifest: RegistrationSweepManifest },
): SipaSweepCall {
  return buildRegistrationSweepCall({
    deployed: params.deployed,
    sipaFactory: params.manifest.sipaFactory,
    sipa: payload.sipaAddress,
    deployArgs: payload.sipaArgs,
    registrationData: payload.registrationData,
    consentSig: payload.consentSig,
    bootstrap: payload.bootstrap,
    domainAuth: payload.domainAuth,
    signedTerms: payload.signedTerms,
    r1Install: payload.r1Install,
    token: params.manifest.token,
    relayer: params.relayer,
    multicall3: params.manifest.multicall3,
  })
}
