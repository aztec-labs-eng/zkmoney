/** What a zkPassport credentials policy asks a proof to show: version 1 of its evaluator's schema. */

/** The verification methods a policy accepts. `governmentSigned` is every ID its issuer signed. */
export type PolicyMethod = "governmentSigned" | "chip" | "aadhaar"

export interface PolicyRequirements {
  /** 0 asks for no age check. */
  minimumAge: number
  sanctions: "none" | "normal" | "strict"
  faceMatch: "none" | "regular" | "strict"
  methods: PolicyMethod[]
  /** ISO alpha-3 codes the nationality must be in; empty asks for no check. */
  includedCountries: string[]
  /** ISO alpha-3 codes the nationality must not be in; empty asks for no check. */
  excludedCountries: string[]
}

/** The schema version {@link decodeRequirements} reads. */
export const REQUIREMENTS_SCHEMA = 1

const SANCTIONS = ["none", "normal", "strict"] as const
const FACE_MATCH = ["none", "regular", "strict"] as const
const METHODS: readonly [number, PolicyMethod][] = [
  [1, "governmentSigned"],
  [2, "chip"],
  [4, "aadhaar"],
]
const CODES_PER_WORD = 5

// A code's three letters in 24 bits, first letter highest.
const alpha3 = (code: number) =>
  String.fromCharCode((code >> 16) & 0xff, (code >> 8) & 0xff, code & 0xff)

/**
 * Decodes `get_requirements`. The evaluator checks the words before the credentials contract stores
 * them. Word 0 is a header of one byte a value, lowest first: age, sanctions, face match, methods
 * and the two country counts. The other words hold the country codes, the included ones first.
 */
export function decodeRequirements(words: readonly bigint[]): PolicyRequirements {
  const header = (index: number) => Number((words[0]! >> BigInt(8 * index)) & 0xffn)
  const [included, excluded] = [header(4), header(5)]
  const countries = Array.from({ length: included + excluded }, (_, i) => {
    const word = words[1 + Math.floor(i / CODES_PER_WORD)]!
    return alpha3(Number((word >> BigInt(24 * (i % CODES_PER_WORD))) & 0xffffffn))
  })
  const methods = METHODS.filter(([bit]) => (header(3) & bit) !== 0).map(([, method]) => method)
  return {
    minimumAge: header(0),
    sanctions: SANCTIONS[header(1)]!,
    faceMatch: FACE_MATCH[header(2)]!,
    methods: methods.length === 0 ? ["governmentSigned"] : methods,
    includedCountries: countries.slice(0, included),
    excludedCountries: countries.slice(included),
  }
}
