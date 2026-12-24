/**
 * The open registration an account record names, on a browser that never held it. A sign-in that
 * reaches an account the Registry does not name yet picks its signup up at the address the record's
 * broadcast published, at the fee that address commits to, instead of claiming the tag again.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { bytesToHex, type Address, type Hex } from "viem"
import { predictAccountAddressLocally } from "@obsidion/l1-contracts/account.js"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { backupKeyEntry, type AccountRecord, type ObsidionWallet } from "@obsidion/sdk"
import { composeWireNameHash } from "../../core/services/wireDomain"
import { deriveBootstrapKey } from "../../oxide/oxideAccountKeys"
import { deriveRegistrationAddress } from "../../oxide/oxideRegistration"
import { createRegistrationSipaDeriver } from "../../oxide/oxideRegistrationDeps"
import { credentialIdToMetadata, metadataToCredentialId } from "../../oxide/oxideWebAuthn"
import { parseKeyMetadata } from "../../oxide/passkeyEnvelope"
import { loadRecords } from "../store/persistentStore"
import { within } from "../runtime/runtime"
import {
  isTerminalRegistrationPhase,
  registrationId,
  type PendingRegistrationBackup,
  type PendingRegistrationRecord,
} from "./registrationRecord"
import type { SipaDeposits } from "../deposits/sipaDeposits"
import type { Page } from "../page/page"
import type { RegistrationPage } from "./registrationFacts"
import { makeRegistrationDepositSeeder } from "./registrationDepositSeed"
import { sipaEventSeen } from "./registrationResume"
import type { RegistrationStore } from "./registrations"

/** How long a sign-in waits to read the record's broadcast off its account's PXE before it restores
 *  nothing. A browser that never held the account syncs the token's events for it from scratch. */
export const RESTORE_BROADCAST_READ_MS = 30_000

/** What restoring derives with: the deployment and its L1, the account's stores, and the wallet
 *  whose PXE holds the account's `SIPA` events. */
export interface RegistrationRestoreDeps {
  page: Pick<RegistrationPage, "chain"> & Pick<Page, "now">
  wallet: Pick<ObsidionWallet, "getPrivateEvents" | "atAnchor">
  /** Registers what the PXE reads the account's `SIPA` events with: the senders their tags name
   *  and `tuple`'s token, which sent them. A browser that never held the account holds neither. */
  eventSources: (tuple: OxideEnvTuple) => Promise<unknown>
  networkId: string
  masterSecret: Fr
  l2Address: Hex
  registrations: Pick<RegistrationStore, "view" | "apply">
  sipaDeposits: Pick<SipaDeposits, "apply" | "applyAll">
}

/** The backup a registration installs after the sign-up passkey, as the record lists it. */
function recordedBackup(
  entry: AccountRecord["keys"][number],
): PendingRegistrationBackup | undefined {
  const parsed = parseKeyMetadata(entry.metadata)
  if (parsed.kind !== "envelope-prefixed" || !parsed.credentialId) return undefined
  const backup = {
    pubkey: entry.key,
    credentialId: credentialIdToMetadata(parsed.credentialId),
    envelope: bytesToHex(parsed.envelope),
  }
  // Only a backup whose install rebuilds the record's own entry.
  return backupKeyEntry(backup).metadata.toLowerCase() === entry.metadata.toLowerCase()
    ? backup
    : undefined
}

/**
 * The account's open registration, restored from `record` when this browser holds none: the deposit
 * address derived from the recorded fee and salt and seeded for the deposit sync, and the keys in the
 * record's order, the sign-up passkey first. Its terms are the record's: the hold's end, the signed
 * schedule at the recorded fee, and the link that funds it, each only where the record kept it, and
 * none for a record written before terms. A record a rotation wrote names no address, and one whose
 * keys this wallet would not install the same way restores nothing; nor does a browser that holds the
 * account's open registration already, which its sign-in resumes the way it always has. It throws
 * when the account holds no `SIPA` event of the record's broadcast for the derived address. That
 * broadcast is filed as the address's landed one, so the address's funding owes it again and its
 * sweep is requested from this browser.
 */
export async function restoreRecordedRegistration(
  deps: RegistrationRestoreDeps,
  record: AccountRecord,
): Promise<PendingRegistrationRecord | undefined> {
  const [root, second, ...rest] = record.keys
  if (!record.salt || !root || rest.length > 0) return undefined
  const backup = second && recordedBackup(second)
  if (second && !backup) return undefined
  const account = predictAccountAddressLocally(
    record.factory,
    deriveBootstrapKey(deps.masterSecret).address as Address,
  )
  const { registrations } = deps
  const held = (await loadRecords(registrations.view)).some(
    (r) =>
      r.account.toLowerCase() === account.toLowerCase() && !isTerminalRegistrationPhase(r.phase),
  )
  if (held) return undefined
  const { tuple, env, publicClient } = await deps.page.chain.oxideEnv.read()
  const nameHash = composeWireNameHash(record.tag, env.ensDomain)
  const { derivation, seed } = await deriveRegistrationAddress(
    {
      ...deps,
      deriveRegistrationSipa: createRegistrationSipaDeriver({ publicClient, env, tuple }),
    },
    account,
    nameHash,
    record.fee,
    record.salt,
  )
  // The record keeps the fee and the salt, but the address also commits to what the deployment
  // gives today: the resolver operator it selects, the rollup and the name's domain. Only the
  // `SIPA` event the record's broadcast sent the account shows it published this address.
  const salt = record.salt
  const published = await within(
    deps.eventSources(tuple).then(() =>
      sipaEventSeen(deps.wallet, tuple, deps.l2Address, {
        salt,
        intentHash: derivation.registration,
      }),
    ),
    "restore broadcast read",
    { ms: RESTORE_BROADCAST_READ_MS },
  )
  if (!published)
    throw new WalletError(
      "recovery.restoreUnread",
      `no broadcast of the record published ${derivation.sipaAddress}`,
    )
  await makeRegistrationDepositSeeder(deps.sipaDeposits, {
    feeToken: env.feeToken,
    l1ChainId: env.l1ChainId,
    networkId: deps.networkId,
    now: deps.page.now,
  })(seed)
  // Before the registration's record, whose presence ends a restore: a crash in between files it
  // again.
  const address = registrationId(derivation.sipaAddress)
  await deps.sipaDeposits.applyAll([
    [
      address,
      {
        type: "broadcastOwed",
        address,
        owed: { kind: "registration", source: { type: "registration", account } },
        at: deps.page.now(),
      },
    ],
    [address, { type: "broadcastLanded" }],
  ])
  const recorded = record.terms
  const change = await registrations.apply(derivation.sipaAddress, {
    type: "restored",
    ...(recorded && {
      terms: {
        deadline: recorded.deadline,
        ...(recorded.signed && {
          fee: record.fee.toString(),
          minDeposit: recorded.signed.minDeposit.toString(),
          feeWaived: recorded.signed.reduced,
        }),
        ...(recorded.paylink && {
          paylinkFunded: true,
          paylinkId: recorded.paylink.id,
          ...(recorded.paylink.deposit && { paylinkDeposit: true }),
        }),
      },
    }),
    record: {
      account,
      tag: record.tag,
      nameHash,
      l2Address: deps.l2Address,
      r1Key: root.key,
      credentialId: metadataToCredentialId(root.metadata),
      ...(backup ? { backup } : {}),
      l1ChainId: env.l1ChainId,
      sipaAddress: derivation.sipaAddress,
      fee: record.fee.toString(),
      depositToken: env.feeToken,
    },
  })
  return change?.record
}
