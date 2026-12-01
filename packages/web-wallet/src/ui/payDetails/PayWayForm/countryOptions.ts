import { BANK_COUNTRIES } from "@obsidion/front-core"

/** Every country a bank account can be in, by its name in the device's language, A to Z. */
export function countryOptions(locales: readonly string[]): { code: string; name: string }[] {
  const names = new Intl.DisplayNames([...locales, "en"], { type: "region" })
  return BANK_COUNTRIES.map((code) => ({ code, name: names.of(code) ?? code })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )
}
