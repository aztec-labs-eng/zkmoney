/**
 * Manual sweep for a funded registration deposit: the user submits the relayer's own
 * register-deploy-and-sweep for a SIPA no relayer picked up. It registers the name, pays the
 * on-chain registration fee out of the deposit (a broadcast-time waiver is honored), and bridges
 * the remainder — manual only skips the relayer, never the fee.
 *
 * Nothing extra is persisted for this path: one passkey assertion recovers the master secret, the
 * derivation is recomputed and checked against the record's address before anything is signed
 * (fail closed), and the NameClaim comes from the broadcast-time cache. The submission rides the
 * same injected-wallet / desktop-bridge channel as the plain deposit's self-sweep.
 */

import { createPublicClient, type Address, type Hex, type PublicClient } from "viem"
import { EMPTY_FEE_WAIVER, type SweepSigStruct } from "@obsidion/sdk"
import {
  buildRegistrationSelfSweepCall,
  createRegistrationSipaDeriver,
  NameClaimStore,
  signRegistrationConsent,
  type PendingRegistrationRecord,
} from "@obsidion/front-core"
import { getConfig, l1Transport } from "../../config/env"
import { oxideEnvFor } from "../../config/oxideTuple"
import { readSipaDeployed, sweepManifestFrom } from "../deposit/sipaSweep"
import {
  desktopBridgeChannel,
  injectedWalletChannel,
  type L1ExitChannel,
  type L1ExitStage,
} from "../deposit/sipaRecovery"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import { getPendingStore } from "./webRegistration"
import type { OnboardingKeys } from "./oxideOnboarding"

/** Waiver fields ride the claim record as plain JSON; typed here until the store interface grows them. */
type ClaimWithWaiver = NonNullable<Awaited<ReturnType<NameClaimStore["get"]>>> & {
  waiverSignature?: string
  waiverNonce?: string
  waiverDeadline?: string
}

/** A registration deposit the user can push through by hand: pending, and not already swept. */
export function canManualRegistrationSweep(
  record: Pick<PendingRegistrationRecord, "phase" | "sweptAt" | "sweepTxHash">,
): boolean {
  return (
    (record.phase === "awaiting_deposit" || record.phase === "funded") &&
    record.sweptAt === undefined &&
    record.sweepTxHash === undefined
  )
}

export interface ManualRegistrationSweepOptions {
  /** Recovered account keys — the caller runs the passkey assertion so the prompt has UI context. */
  keys: Pick<OnboardingKeys, "secretKey">
  /** Bridge mode: the address the pool tip is paid to. */
  destination?: Address
  /** Injected-wallet mode: pins the submitting account. */
  from?: Hex
  onStage?: (stage: L1ExitStage) => void
}

/**
 * Re-derive, guard, and submit the registration sweep for `record`. Resolves to the L1 tx hash;
 * the record gets `sweepTxHash` stamped and the detection tick confirms from the Sweep event as
 * usual — this path never writes `sweptAt` itself.
 */
export async function manualRegistrationSweep(
  record: PendingRegistrationRecord,
  opts: ManualRegistrationSweepOptions,
): Promise<Hex> {
  const config = getConfig()
  const { tuple, env, publicClient } = await oxideEnvFor(config)

  const derive = createRegistrationSipaDeriver({
    publicClient,
    env,
    tuple,
    network: config.network,
  })
  const derivation = await derive({
    owner: record.account as Address,
    nameHash: record.nameHash as Hex,
    l2Address: record.l2Address as Hex,
    beneficiaryId: record.beneficiaryId,
    masterSecret: opts.keys.secretKey,
  })
  if (derivation.sipaAddress.toLowerCase() !== record.sipaAddress.toLowerCase()) {
    throw new Error(
      "This claim's details point to a different deposit address, so the sweep was stopped before signing.",
    )
  }

  const claim = (await NameClaimStore.get().get(record.l2Address)) as ClaimWithWaiver | null
  if (!claim || claim.nameHash?.toLowerCase() !== record.nameHash.toLowerCase()) {
    throw new Error(
      "This device doesn't hold the reservation for this name. Open the registration screen and register again.",
    )
  }
  if (Number(claim.deadline) * 1000 < Date.now()) {
    throw new Error(
      "The reservation behind this deposit has expired. Open the registration screen and register again to get a fresh one.",
    )
  }

  const balance = await publicClient.readContract({
    address: record.depositToken as Address,
    abi: [
      {
        type: "function",
        name: "balanceOf",
        stateMutability: "view",
        inputs: [{ type: "address" }],
        outputs: [{ type: "uint256" }],
      },
    ] as const,
    functionName: "balanceOf",
    args: [record.sipaAddress as Address],
  })
  if (balance === 0n) {
    throw new Error("This deposit has already been swept. It will appear in your balance shortly.")
  }

  const consentSig = await signRegistrationConsent(
    opts.keys.secretKey,
    derivation.registrationData,
    env.l1ChainId,
    env.registry,
  )
  const feeWaiver: SweepSigStruct = claim.waiverSignature
    ? {
        nonce: BigInt(claim.waiverNonce ?? "0"),
        deadline: BigInt(claim.waiverDeadline ?? "0"),
        signature: claim.waiverSignature as Hex,
      }
    : EMPTY_FEE_WAIVER

  const l1Client: PublicClient = createPublicClient({ transport: l1Transport(config) })
  const channel = await registrationSweepChannel(record, l1Client, opts)
  const manifest = sweepManifestFrom(tuple)
  const deployed = await readSipaDeployed(l1Client, record.sipaAddress as Address)
  const call = buildRegistrationSelfSweepCall(
    {
      sipaAddress: record.sipaAddress as Address,
      sipaArgs: derivation.sipaArgs,
      registrationData: derivation.registrationData,
      consentSig,
      domainAuth: {
        nonce: BigInt(claim.nonce),
        deadline: BigInt(claim.deadline),
        signature: claim.signature as Hex,
      },
      feeWaiver,
    },
    {
      deployed,
      relayer: channel.target,
      manifest: {
        registry: env.registry,
        token: record.depositToken as Address,
        subsidyManager: manifest.subsidyManager,
      },
    },
  )

  const hash = await channel.sendTransaction(call.to, call.data)
  if (!(await channel.waitForReceipt(hash))) {
    throw new Error(
      `Sweep transaction ${hash} failed. A relayer may have swept this deposit first, or the deposit is below the registration total. Check the amounts and try again.`,
    )
  }
  await getPendingStore().upsert(record.account, { sweepTxHash: hash })
  return hash
}

/** Same channel split as the plain self-sweep: injected wallet, or the desktop helper page. */
async function registrationSweepChannel(
  record: PendingRegistrationRecord,
  publicClient: PublicClient,
  opts: ManualRegistrationSweepOptions,
): Promise<L1ExitChannel> {
  const config = getConfig()
  if (!isDesktopL1SubmitActive()) {
    return await injectedWalletChannel(config, { from: opts.from, onStage: opts.onStage })
  }
  if (!opts.destination) {
    throw new Error("Enter the Ethereum address that should receive the network tip.")
  }
  return desktopBridgeChannel({
    destination: opts.destination,
    chainId: config.l1ChainId,
    publicClient,
    display: {
      title: "Register your zk.money name",
      lines: [
        ["Name", `${record.tag}.zk.money`],
        ["Deposit address", record.sipaAddress],
        ["Network tip to", opts.destination],
      ],
    },
    onStage: opts.onStage,
  })
}
