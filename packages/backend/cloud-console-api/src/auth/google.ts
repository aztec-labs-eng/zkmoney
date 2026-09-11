import * as oidc from "openid-client"
import type { Identity, Transaction } from "./session.js"
import { DOMAIN } from "./session.js"
import { ConsoleError } from "../sources/types.js"

export function googleConfiguration(clientId: string, secret: string): oidc.Configuration {
  const config = new oidc.Configuration(
    {
      issuer: "https://accounts.google.com",
      authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
      token_endpoint: "https://oauth2.googleapis.com/token",
      jwks_uri: "https://www.googleapis.com/oauth2/v3/certs",
      id_token_signing_alg_values_supported: ["RS256"],
    },
    clientId,
    { client_secret: secret, id_token_signed_response_alg: "RS256" },
    oidc.ClientSecretPost(secret),
  )
  // Token endpoint TLS does not replace signature verification for the ID token.
  oidc.enableNonRepudiationChecks(config)
  config.timeout = 10
  return config
}
export class GoogleLogin {
  constructor(
    private readonly configuration: oidc.Configuration,
    private readonly origin: string,
  ) {}
  async begin(returnTo: string): Promise<{ url: URL; transaction: Transaction }> {
    const verifier = oidc.randomPKCECodeVerifier()
    const transaction = {
      verifier,
      state: oidc.randomState(),
      nonce: oidc.randomNonce(),
      returnTo,
      exp: Math.floor(Date.now() / 1000) + 600,
    }
    const url = oidc.buildAuthorizationUrl(this.configuration, {
      scope: "openid email",
      response_type: "code",
      redirect_uri: `${this.origin}/auth/google/callback`,
      state: transaction.state,
      nonce: transaction.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: "S256",
      hd: DOMAIN,
    })
    return { url, transaction }
  }
  async complete(url: URL, transaction: Transaction): Promise<Identity> {
    try {
      const tokens = await oidc.authorizationCodeGrant(this.configuration, url, {
        expectedState: transaction.state,
        expectedNonce: transaction.nonce,
        pkceCodeVerifier: transaction.verifier,
        idTokenExpected: true,
      })
      const claims = tokens.claims()
      if (
        !claims ||
        claims.hd !== DOMAIN ||
        claims.email_verified !== true ||
        typeof claims.sub !== "string" ||
        !claims.sub ||
        typeof claims.exp !== "number"
      )
        throw new Error("Invalid identity")
      return { sub: claims.sub, hd: DOMAIN, email_verified: true, exp: claims.exp }
    } catch {
      throw new ConsoleError("forbidden", 403)
    }
  }
}
