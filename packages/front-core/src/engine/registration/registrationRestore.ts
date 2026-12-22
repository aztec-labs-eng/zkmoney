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
  type PendingRegistrationBackup,
  type PendingRegistrationRecord,
} from "./registrationRecord"
import type { SipaDeposits } from "../deposits/sipaDeposits"
import type { Page } from "../page/page"
import type { RegistrationPage } from "./registrationFacts"
import { makeRegistrationDepositSeeder } from "./registrationDepositSeed"
import { sipaEventSeen } from "./registrationResume"
import type { RegistrationStore } from "./registrations"

export const RESTORE_BROADCAST_READ_MS = 30_000

export interface RegistrationRestoreDeps {
  page: Pick<RegistrationPage, "chain"> & Pick<Page, "now">
  wallet: Pick<ObsidionWallet, "getPrivateEvents" | "atAnchor">
  eventSources: (tuple: OxideEnvTuple) => Promise<unknown>
  networkId: string
  masterSecret: Fr
  l2Address: Hex
  registrations: Pick<RegistrationStore, "view" | "apply">
  sipaDeposits: Pick<SipaDeposits, "apply">
}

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
  return backupKeyEntry(backup).metadata.toLowerCase() === entry.metadata.toLowerCase()
    ? backup
    : undefined
}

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
