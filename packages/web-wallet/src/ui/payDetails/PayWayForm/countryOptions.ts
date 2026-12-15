import { BANK_COUNTRIES } from "@obsidion/front-core"
import { countryNames } from "../../parts/countryNames"

/** Every country a bank account can be in, by its name in the device's language, A to Z. */
export function countryOptions(locales: readonly string[]): { code: string; name: string }[] {
  const name = countryNames(locales)
  return BANK_COUNTRIES.map((code) => ({ code, name: name(code) })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )
}
