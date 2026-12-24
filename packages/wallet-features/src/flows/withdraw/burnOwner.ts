import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ObsidionAccount } from "@obsidion/sdk"
import type { WithdrawalRecord } from "@obsidion/front-core/headless"

/** The account whose recovery events hold `record`'s burn: the one a rescan read, else `account`. */
export const burnOwner = (
  record: Pick<WithdrawalRecord, "owner">,
  account: Pick<ObsidionAccount, "getAddress">,
): AztecAddress =>
  record.owner ? AztecAddress.fromStringUnsafe(record.owner) : account.getAddress()
