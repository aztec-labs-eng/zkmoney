import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"

/** Named ABI fields from card_common/config.nr. Every field participates in the commitment. */
export interface CardProgramConfig {
  config_version: bigint
  posting_version: bigint
  chain_id: Fr
  protocol_version: Fr
  rollup_id: readonly [bigint, bigint]
  program_id_hash: readonly [bigint, bigint]
  token: AztecAddress
  token_decimals: bigint
  currency: bigint
  currency_decimals: bigint
  record_registry: AztecAddress
  cosigner_registry: AztecAddress
  posting_profile: bigint
  cosigner_profile: bigint
  credential_verifier: AztecAddress
  credential_policy: bigint
  debit_limit: bigint
  debit_window: bigint
  independent_withdraw_delay: bigint
  request_window: bigint
  sponsor_controller: AztecAddress
  portal: EthAddress
  executor: EthAddress
  sponsor_recipient: EthAddress
  payout_profile: bigint
  executor_fee: bigint
  vault_class: Fr
  buffer_class: Fr
  token_class: Fr
  record_registry_class: Fr
  cosigner_registry_class: Fr
  credential_verifier_class: Fr
}
export interface CardVaultConfig {
  program: CardProgramConfig
  buffer: AztecAddress
  initial_cardholder: AztecAddress
}
const uint = (value: bigint, bits: number) => {
  if (typeof value !== "bigint" || value < 0n || value >= 1n << BigInt(bits))
    throw new Error("card_configuration_integer_out_of_range")
  return new Fr(value)
}

/** Explicit source order avoids dependence on object insertion order or JSON serialization. */
export function cardProgramFields(p: CardProgramConfig): Fr[] {
  if (p.rollup_id.length !== 2 || p.program_id_hash.length !== 2)
    throw new Error("card_configuration_invalid_digest")
  return [
    uint(p.config_version, 16),
    uint(p.posting_version, 16),
    p.chain_id,
    p.protocol_version,
    ...p.rollup_id.map((value) => uint(value, 128)),
    ...p.program_id_hash.map((value) => uint(value, 128)),
    p.token.toField(),
    uint(p.token_decimals, 8),
    uint(p.currency, 32),
    uint(p.currency_decimals, 8),
    p.record_registry.toField(),
    p.cosigner_registry.toField(),
    uint(p.posting_profile, 32),
    uint(p.cosigner_profile, 32),
    p.credential_verifier.toField(),
    uint(p.credential_policy, 32),
    uint(p.debit_limit, 128),
    uint(p.debit_window, 64),
    uint(p.independent_withdraw_delay, 64),
    uint(p.request_window, 64),
    p.sponsor_controller.toField(),
    new Fr(BigInt(p.portal.toString())),
    new Fr(BigInt(p.executor.toString())),
    new Fr(BigInt(p.sponsor_recipient.toString())),
    uint(p.payout_profile, 32),
    uint(p.executor_fee, 128),
    p.vault_class,
    p.buffer_class,
    p.token_class,
    p.record_registry_class,
    p.cosigner_registry_class,
    p.credential_verifier_class,
  ]
}
export async function cardConfigurationHashes(config: CardVaultConfig) {
  const fields = cardProgramFields(config.program)
  const program = await poseidon2HashWithSeparator(fields, 0x09bd598a)
  const vault = await poseidon2HashWithSeparator(
    [new Fr(1), program, config.buffer.toField(), config.initial_cardholder.toField()],
    0x5aafe55b,
  )
  return {
    program,
    vault,
    fields: [...fields, config.buffer.toField(), config.initial_cardholder.toField()],
  }
}
