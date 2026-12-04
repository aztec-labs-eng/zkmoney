/** The countries the country check offers, ISO 3166-1 alpha-2. The service decides which are supported. */
export const COUNTRIES = [
  "AR",
  "AT",
  "AU",
  "BE",
  "BR",
  "CA",
  "CH",
  "CL",
  "CO",
  "DE",
  "DK",
  "ES",
  "FI",
  "FR",
  "GB",
  "IE",
  "IT",
  "JP",
  "MX",
  "NL",
  "NO",
  "NZ",
  "PE",
  "PL",
  "PT",
  "SE",
  "SG",
  "US",
  "UY",
] as const

/** A country's name in English, from the browser. */
export function countryName(code: string): string {
  return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code
}

/** A country's flag, from its two regional indicator letters. */
export function countryFlag(code: string): string {
  return String.fromCodePoint(...[...code].map((c) => 0x1f1a5 + c.charCodeAt(0)))
}
