/**
 * The witness a subscribe on the open (sponsored) rail rides: oxide's NamePortal message attesting
 * that this wallet's OxideAccount holds a name, plus the bootstrap key that binds the L2 address.
 *
 * Nothing is stored. The account and the name it holds are read from L1, the message witnesses are
 * recovered by scanning the Inbox's `MessageSent` logs, and the binding signature re-derives from
 * the master secret — so a wallet restored on a fresh device rebuilds the whole set. A subscription
 * note already held makes the scan unnecessary.
 *
 * A subscribe cannot be built while no name is registered, no message has been emitted, one is in
 * the Inbox but the rollup has not imported it, or this FPC already consumed the only one with the
 * note still syncing; the route gate holds sponsored flows on those states.
 */
import { useEffect, useState } from "react"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type { Address, Hex } from "viem"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  findRegistrationMessage,
  registrationInbox,
  REGISTRATION_MESSAGE_SECRET,
  waitForRegistrationMessage,
  type ClaimFpcGateWitness,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import {
  createOxideL1Reader,
  deriveBootstrapKey,
  resolveOxideAccountFactory,
  useAccountContext,
  useAztecContext,
  useContractServiceContext,
} from "@obsidion/front-core"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { WebWalletConfig } from "../../config/env"
import { l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import { isDemoMode } from "../../dev/demoFlag"
import { claimSponsorContext } from "./accountSetup"
import { buildOxideAccountBinding, type OnboardingKeys } from "./oxideOnboarding"
import { RAIL_REGISTERED } from "./rails"

export interface RegistrationRailDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  config: WebWalletConfig
  /**
   * Reads the deployment generation this gate evaluates against. A ClaimFPC pins its registry,
   * account factory and NamePortal in its on-chain Config, so a gate read against any other
   * generation can never satisfy it.
   */
  readTuple: () => Promise<OxideEnvTuple>
  /** The ClaimFPC the message has to name as its recipient. */
  fpcAddress: AztecAddress
}

/**
 * Why the sponsored rail cannot bill this account yet: this wallet's OxideAccount holds no name, or
 * the portal has sent no message about it (the registration is still being swept), or the message
 * is in the Inbox but the rollup has not imported it (`messageHash` is what to wait on), or this
 * FPC consumed the only one — only this account could have — and the PXE has not synced the note.
 */
export type RegistrationPending =
  | { pending: "message" }
  | { pending: "import"; messageHash: Fr }
  | { pending: "note" }

/** The registration gate's witness, or the wait for a message the rollup can prove against. */
export type RegistrationGate = { gate: ClaimFpcGateWitness } | RegistrationPending

/** Thrown when a sponsored batch needs a subscribe the registration message cannot yet gate. */
export class RegistrationPendingError extends Error {
  constructor(readonly state: RegistrationPending) {
    super("your registration has not reached the network yet")
    this.name = "RegistrationPendingError"
  }
}

export async function registrationGateWitness(
  deps: RegistrationRailDeps,
  keys: Pick<OnboardingKeys, "account" | "secretKey">,
): Promise<RegistrationGate> {
  const [tuple, info] = await Promise.all([deps.readTuple(), deps.wallet.node.getNodeInfo()])
  const publicClient = l1PublicClient(deps.config)
  const l1 = createOxideL1Reader(publicClient)

  // What the portal attested about. The gate re-derives this account in-circuit from the same key,
  // so reading it here only locates the message.
  const oxideAccount = await l1.predictAccountAddress(
    resolveOxideAccountFactory({ tuple }),
    deriveBootstrapKey(keys.secretKey).address,
  )
  // `nameOf` on the NameRegistry — the same read the portal made when it sent the message.
  const nameHash = await l1.readNameOf(requireTupleField(tuple, "registry") as Address, oxideAccount)
  if (/^0x0*$/.test(nameHash)) return { pending: "message" }

  const message = await findRegistrationMessage(
    registrationInbox(publicClient, info.l1ContractAddresses.inboxAddress),
    deps.wallet.node,
    {
      fpc: deps.fpcAddress,
      namePortal: EthAddress.fromString(requireTupleField(tuple, "namePortal")),
      owner: EthAddress.fromString(oxideAccount),
      nameHash: Buffer.from(nameHash.replace(/^0x/, ""), "hex"),
      rollupVersion: info.rollupVersion,
    },
  )
  if (!message) return { pending: "message" }
  if (message.status === "pending") return { pending: "import", messageHash: message.messageHash }
  if (message.status === "consumed") return { pending: "note" }
  return {
    gate: {
      kind: "registration",
      ...(await buildOxideAccountBinding(keys, nameHash as Hex)),
      secret: REGISTRATION_MESSAGE_SECRET,
      leafIndex: new Fr(message.leafIndex),
    },
  }
}

/**
 * Why the sponsored rail cannot bill this account, or false when it can: it holds a subscription
 * note, or its registration message is ready. That is the one state the route gate waits on — any
 * other failure reads as billable, so the flow itself surfaces it rather than the gate.
 */
export async function sponsoredRailPending(
  deps: Parameters<typeof claimSponsorContext>[0],
): Promise<RegistrationPending | false> {
  try {
    await claimSponsorContext(deps, RAIL_REGISTERED)
    return false
  } catch (error) {
    return error instanceof RegistrationPendingError ? error.state : false
  }
}

/** How long the gate waits before re-asking L1 or the PXE; the sweep takes a few L1 blocks. */
const RECHECK_INTERVAL_MS = 12_000

/**
 * {@link sponsoredRailPending} for the route gate: held until the reads answer, then re-asked
 * while pending so the held screen opens on its own. A message the rollup has yet to import is
 * waited on through the node rather than re-scanned from L1.
 */
export function useSponsoredRailPending(): boolean {
  const demoMode = isDemoMode()
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { contractService } = useContractServiceContext()
  const [pending, setPending] = useState(true)
  useEffect(() => {
    if (demoMode || !obsidionWallet || !obsidionAccount || !contractService) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let live = true
    const check = async () => {
      const waiting = await sponsoredRailPending({
        wallet: obsidionWallet,
        account: obsidionAccount,
        contractService,
      })
      if (!live) return
      setPending(Boolean(waiting))
      if (!waiting) return
      if (waiting.pending === "import") {
        await waitForRegistrationMessage(obsidionWallet.node, waiting.messageHash, {
          timeoutSeconds: RECHECK_INTERVAL_MS / 1000,
        }).catch(() => undefined)
        if (live) void check()
      } else {
        timer = setTimeout(() => void check(), RECHECK_INTERVAL_MS)
      }
    }
    void check()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [demoMode, obsidionWallet, obsidionAccount, contractService])
  // Demo fixtures have no live PXE or registration message to wait for.
  return demoMode ? false : pending
}
