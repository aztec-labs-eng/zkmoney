/**
 * An ABI input map as `Prover.toml`, for the generators that derive one from real data.
 *
 * Structure comes from the map, so nothing here names a circuit field: a witness struct that gains
 * one reaches the file through whichever function built the map, or not at all. That is the whole
 * anti-rot property, and it is why a generated Prover.toml carries no `[return]` block — a
 * circuit's public outputs are its own to compute, and noirc_abi reads a supplied one as an input
 * it must be given.
 */

/** A decimal small enough to sit in a TOML integer; anything else stays a quoted string. */
const scalar = (value: string): string => (/^\d{1,15}$/.test(value) ? value : `"${value}"`)

/** Scalars and arrays at each level, then one `[table]` per nested object, as noirc_abi reads it. */
export function toToml(map: Record<string, unknown>, path: string[] = []): string {
  const scalars: string[] = []
  const tables: string[] = []
  for (const [key, value] of Object.entries(map)) {
    if (Array.isArray(value)) {
      scalars.push(`${key} = [${value.map((v) => scalar(String(v))).join(", ")}]`)
    } else if (value !== null && typeof value === "object") {
      tables.push(toToml(value as Record<string, unknown>, [...path, key]))
    } else {
      scalars.push(`${key} = ${scalar(String(value))}`)
    }
  }
  const header = path.length === 0 ? "" : `[${path.join(".")}]\n`
  return `${header}${scalars.join("\n")}\n${scalars.length > 0 ? "\n" : ""}${tables.join("")}`
}
