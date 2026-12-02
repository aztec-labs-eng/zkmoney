/** A country's name in the device's language, by its ISO 3166 code: "Czechia". */
export function countryNames(locales: readonly string[]): (code: string) => string {
  const names = new Intl.DisplayNames([...locales, "en"], { type: "region" })
  return (code) => names.of(code) ?? code
}
