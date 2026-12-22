import type { WaitOpts } from "@aztec-labs/aztec.js/contracts"
import { TxStatus } from "@aztec-labs/stdlib/tx"

export * from "@obsidion/core/constants"

export const DEFAULT_WAIT_OPTS: WaitOpts = {
  waitForStatus: TxStatus.PROPOSED,
}

export const MAX_WITNESS_LEN = 500

export const PASSKEY_SET_INDEX = 485

export const CAPSULE_SLOT = 1234
