/**
 * Where a supplier wants to be paid, read out of an email body.
 *
 * The implementation is `@obsidion/mail-core`, so the extension and the scanner read a remittance
 * block the same way. This path stays because everything downstream imports it.
 */

export {
  completePayout,
  formatIban,
  parseIban,
  payoutInBody,
  type Iban,
  type PayoutAddress,
  type PayoutDetails,
  type PayoutFallback,
  type PayoutHints,
  type UkAccount,
} from "@obsidion/mail-core"
