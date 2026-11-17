import { WalletError } from "@obsidion/core/errors"
import {
  createOxideL1Reader,
  deriveBootstrapKey,
  resolveOxideIdentity,
  type AccountKeysPorts,
  type AccountKeysQuery,
  type BackupRotationRecord,
  type ReadonlyStore,
  type RecordSet,
} from "@obsidion/front-core"
import { isPhysicalOnly, providerNameFor } from "@obsidion/passkey-web"
import { l1PublicClient } from "../../config/oxideTuple"
import {
  authenticatorFor,
  type AuthenticatorRecord,
} from "../../platform/auth/WebPasskeyIdentityMap"
import type { Session } from "../../session/session"
import { generationAddresses } from "../registration/generationAddresses"
import { loadOxideGenerations } from "../registration/oxideGenerations"

type AccountKeysParts = Pick<Session, "page" | "auth" | "device" | "wallet" | "contractService">

/** The unlocked session's keys, with its signing key as hex. */
async function sessionKeys(auth: AccountKeysParts["auth"]) {
  const keys = await auth.sessionKeys()
  if (!keys) throw new WalletError("account.locked", "wallet locked")
  const pubkeyHex = (await keys.authProvider.getPubkeys())
    .map((part) => part.toString("hex"))
    .join("")
  return { ...keys, pubkeyHex }
}

/**
 * The key read's ports over this browser's session: the account its generation catalog resolves,
 * the keys its L1 client reads, and the managers its passkey map recorded.
 */
export function accountKeyPorts(own: AccountKeysParts): AccountKeysPorts {
  return {
    identity: async (address, signal) => {
      const { secretKey, pubkeyHex } = await sessionKeys(own.auth)
      const [wallet, contractService] = await Promise.all([
        own.wallet.ready(signal),
        own.contractService.ready(signal),
      ])
      const generations = await loadOxideGenerations(wallet, contractService, own.page)
      return resolveOxideIdentity(
        generations,
        deriveBootstrapKey(secretKey).address,
        address,
        generationAddresses(own.page, `0x${pubkeyHex}`)(secretKey, address),
      )
    },
    reader: {
      readAuthKeysCounted: (account, max) =>
        createOxideL1Reader(l1PublicClient(own.page.config)).readAuthKeysCounted(account, max),
    },
    sessionPubkey: async () => (await sessionKeys(own.auth)).pubkeyHex,
    providerFor: (pubkeyHex) =>
      providerFor(authenticatorFor(own.device.get().passkeyMap, pubkeyHex)),
  }
}

/** The manager this browser recorded for a key; a hardware key no table names is called what it is. */
function providerFor(record: AuthenticatorRecord | undefined): string | undefined {
  if (!record) return undefined
  const named = providerNameFor(record.prfAaguid)
  if (named) return named
  const securityKey =
    record.securityKey ||
    record.authenticatorType === "security-key" ||
    Boolean(record.inferredTransports) ||
    isPhysicalOnly(record.transports)
  return securityKey ? "Security key" : undefined
}

/**
 * Reads the account's keys again when a backup rotation is done: its key was installed well
 * before, so the read lists the backup. Returns the stop.
 */
export function readKeysOnDone(
  keys: AccountKeysQuery,
  rotations: ReadonlyStore<RecordSet<BackupRotationRecord>>,
  identity: Session["identity"],
): () => void {
  const count = () => rotations.get().records.filter((record) => record.phase === "done").length
  let done = count()
  return rotations.subscribe(() => {
    const before = done
    done = count()
    const address = identity.get().value?.address
    if (done > before && address) keys(address).refresh()
  })
}
