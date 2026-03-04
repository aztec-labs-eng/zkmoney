/**
 * Primus Page Core SDK wrapper for generating zkTLS attestation
 * of a Twitter/X screen_name.
 *
 * Mirrors the React Native flow but uses the browser WASM-based Page Core SDK.
 */

import { PrimusPageCoreTLS } from "@primuslabs/zktls-page-core-sdk"
import { generateTwitterAuthHeader } from "src/lib/twitterAuth"
import { PRIMUS_APP_ID, PRIMUS_APP_SECRET } from "src/config/relayer"
import type { AttestationFile } from "@obsidion/sdk"

const TWITTER_SETTINGS_URL = "https://api.x.com/1.1/account/settings.json"

/**
 * Generate a zkTLS attestation proving the Twitter screen_name
 * returned by the Twitter API for the authenticated user.
 *
 * @param accessToken - OAuth 1.0a access token
 * @param accessTokenSecret - OAuth 1.0a access token secret
 * @returns AttestationFile ready for parseHashingData()
 */
export async function generateTwitterAttestation(
  accessToken: string,
  accessTokenSecret: string,
  screenName: string,
): Promise<AttestationFile> {
  // 1. Initialize Primus SDK
  const primus = new PrimusPageCoreTLS()
  console.log("PRIMUS_APP_ID", PRIMUS_APP_ID)
  const primusInit = await primus.init(PRIMUS_APP_ID, PRIMUS_APP_SECRET)
  console.log("primusInit", primusInit)

  // 2. Build OAuth auth header for the Twitter API request
  const authHeader = generateTwitterAuthHeader(
    TWITTER_SETTINGS_URL,
    "GET",
    accessToken,
    accessTokenSecret,
  )
  console.log("authHeader", authHeader)

  // 3. Set up attestation request parameters
  const attRequest = primus.generateRequestParams(
    {
      url: TWITTER_SETTINGS_URL,
      method: "GET",
      header: {
        Authorization: authHeader,
      },
      body: "",
    },
    [
      {
        keyName: "screen_name",
        parsePath: "$.screen_name",
        parseType: "",
      },
    ],
  )

  // 4. Configure attestation conditions (SHA256 on screen_name)
  attRequest.setAttConditions([
    [
      {
        field: "screen_name", // Must match keyName
        op: "SHA256",
        value: "",
      },
    ],
  ])

  // 5. Set attestation mode to proxytls
  attRequest.setAttMode({ algorithmType: "proxytls" })

  // 6. Sign and start attestation
  const signedParams = await primus.sign(attRequest.toJsonString())
  const attestationResult = await primus.startAttestation(signedParams)

  // 7. Construct AttestationFile matching the expected format for parseHashingData()
  // The Primus SDK returns an attestation object. We need to wrap it in the
  // AttestationFile structure that parseHashingData expects.
  const attestationFile: AttestationFile = buildAttestationFile(attestationResult, screenName)

  return attestationFile
}

/**
 * Build an AttestationFile from the raw Primus attestation result.
 *
 * The Primus Page Core SDK returns an Attestation object with signature,
 * public attestation data, and private data. We transform it into the
 * AttestationFile format consumed by parseHashingData().
 */
function buildAttestationFile(
  attestation: Record<string, unknown>,
  screenName: string,
): AttestationFile {
  console.log("raw primus attestation", JSON.stringify(attestation, null, 2))
  // The Primus SDK returns the attestation in a format that may need
  // adaptation. If the result already has public_data/private_data structure,
  // pass it through. Otherwise, construct it from individual fields.
  if (attestation.public_data && attestation.private_data) {
    return attestation as unknown as AttestationFile
  }

  // Construct from the Primus attestation format
  return {
    public_data: [
      {
        attestation: {
          recipient:
            (attestation.recipient as string) ?? "0x0000000000000000000000000000000000000000",
          request:
            attestation.request as AttestationFile["public_data"][0]["attestation"]["request"],
          responseResolves: {
            oneUrlResponseResolve: [
              {
                keyName: "screen_name",
                parseType: "",
                parsePath: "$.screen_name",
              },
            ],
          },
          data: attestation.data as string,
          attConditions:
            typeof attestation.attConditions === "string"
              ? attestation.attConditions
              : JSON.stringify(attestation.attConditions),
          timestamp: attestation.timestamp as number,
          additionParams:
            typeof attestation.additionParams === "string"
              ? attestation.additionParams
              : JSON.stringify(attestation.additionParams),
        },
        signature: Array.isArray(attestation.signatures)
          ? (attestation.signatures as string[])[0]
          : (attestation.signature as string),
      },
    ],
    private_data: [
      {
        plain_json_response: [
          {
            id: "screen_name",
            content: screenName,
          },
        ],
      },
    ],
  }
}
