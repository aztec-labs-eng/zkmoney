/**
 * Google issues one OAuth client per application type, and the client id is the `aud` of every
 * id_token it mints — so mobile (iOS client) and the web wallet (Web client) present different
 * auds for the same user. The deploy env carries them as one comma-separated list; each entry
 * becomes its own aud on the OidcKeyRegistry.
 *
 * Blank entries are dropped rather than passed through: the empty string hashes to a perfectly
 * valid aud, so a trailing comma would allowlist a client nobody controls.
 */
export function parseGoogleClientIds(raw: string | undefined): string[] {
  return [
    ...new Set(
      raw
        ?.split(",")
        .map((id) => id.trim())
        .filter(Boolean) ?? [],
    ),
  ]
}
