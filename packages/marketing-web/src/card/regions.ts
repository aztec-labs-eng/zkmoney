export const CARD_REGIONS = [
  "East Asia and Pacific",
  "Europe and Central Asia",
  "Latin America and the Caribbean",
  "Middle East, North Africa, Afghanistan and Pakistan",
  "North America",
  "South Asia",
  "Sub-Saharan Africa",
] as const

export type CardRegion = (typeof CARD_REGIONS)[number]

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase()
}

export function isValidEmail(raw: string): boolean {
  const email = normalizeEmail(raw)
  return email.length <= 254 && EMAIL_PATTERN.test(email)
}

export function isCardRegion(value: string): value is CardRegion {
  return (CARD_REGIONS as readonly string[]).includes(value)
}
