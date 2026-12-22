export function countryNames(locales: readonly string[]): (code: string) => string {
  const names = new Intl.DisplayNames([...locales, "en"], { type: "region" })
  return (code) => names.of(code) ?? code
}
