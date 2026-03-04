/**
 * Client-side Twitter OAuth 1.0a flow.
 *
 * The OAuth request_token and access_token calls are proxied through
 * the relayer backend because Twitter's API does not support browser CORS.
 *
 * The OAuth Authorization header for authenticated API calls (used by the
 * zkTLS attestation) is still generated client-side.
 */

import OAuth from "oauth-1.0a"
import CryptoJS from "crypto-js"
import { TWITTER_CONSUMER_KEY, TWITTER_CONSUMER_SECRET, RELAYER_URL } from "src/config/relayer"

const TWITTER_AUTHORIZE_URL = "https://api.twitter.com/oauth/authorize"

export interface TwitterTokens {
  accessToken: string
  accessTokenSecret: string
  screenName: string
  userId: string
}

function createOAuthClient(): OAuth {
  return new OAuth({
    consumer: {
      key: TWITTER_CONSUMER_KEY,
      secret: TWITTER_CONSUMER_SECRET,
    },
    signature_method: "HMAC-SHA1",
    hash_function(baseString: string, key: string) {
      return CryptoJS.HmacSHA1(baseString, key).toString(CryptoJS.enc.Base64)
    },
  })
}

// Generate OAuth 1.0a signature
function generateSignature(
  method: string,
  url: string,
  params: Record<string, string>,
  consumerSecret: string,
  tokenSecret: string = "",
): string {
  // Sort parameters
  const sortedParams = Object.keys(params)
    .sort()
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(params[key])}`)
    .join("&")

  // Create signature base string
  const signatureBase = [
    method.toUpperCase(),
    encodeURIComponent(url),
    encodeURIComponent(sortedParams),
  ].join("&")

  // Create signing key
  const signingKey = `${encodeURIComponent(consumerSecret)}&${encodeURIComponent(tokenSecret)}`

  // Generate signature
  const signature = CryptoJS.HmacSHA1(signatureBase, signingKey).toString(CryptoJS.enc.Base64)

  return signature
}

/**
 * Generate the OAuth 1.0a Authorization header for a given request.
 * Used when making authenticated API calls (e.g. for zkTLS attestation).
 */
export function generateTwitterAuthHeader(
  url: string,
  method: string,
  tokenKey?: string,
  tokenSecret?: string,
): string {
  const oauth = createOAuthClient()
  const requestData = { url, method }
  const token = tokenKey && tokenSecret ? { key: tokenKey, secret: tokenSecret } : undefined
  const authHeader = oauth.toHeader(oauth.authorize(requestData, token))
  return authHeader.Authorization
}

/**
 * Full Twitter OAuth 1.0a sign-in flow using a popup window.
 *
 * 1. POST relayer/twitter/request_token → get temporary oauth_token
 * 2. Open authorize URL in popup
 * 3. Listen for callback redirect containing oauth_verifier
 * 4. POST relayer/twitter/access_token → get permanent tokens + screen_name
 */
export async function signInWithTwitter(): Promise<TwitterTokens> {
  // Step 1: Get request token via relayer proxy
  const callbackUrl = `${window.location.origin}/twitter-callback`

  const requestTokenRes = await fetch(`${RELAYER_URL}/twitter/request_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ callbackUrl }),
  })

  if (!requestTokenRes.ok) {
    const err = await requestTokenRes.json().catch(() => ({}))
    throw new Error(
      `Failed to get request token: ${
        (err as Record<string, string>).error ?? requestTokenRes.status
      }`,
    )
  }

  const { body: requestTokenBody } = (await requestTokenRes.json()) as { body: string }
  const requestTokenParams = new URLSearchParams(requestTokenBody)
  const oauthToken = requestTokenParams.get("oauth_token")
  const oauthTokenSecret = requestTokenParams.get("oauth_token_secret")

  if (!oauthToken || !oauthTokenSecret) {
    throw new Error("Missing oauth_token or oauth_token_secret from request_token response")
  }

  // Step 2: Open authorize URL in popup and wait for callback
  const { oauthVerifier } = await openTwitterPopup(oauthToken)

  // Step 3: Exchange for access token via relayer proxy
  const accessTokenRes = await fetch(`${RELAYER_URL}/twitter/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      oauthToken,
      oauthTokenSecret,
      oauthVerifier,
    }),
  })

  if (!accessTokenRes.ok) {
    const err = await accessTokenRes.json().catch(() => ({}))
    throw new Error(
      `Failed to get access token: ${
        (err as Record<string, string>).error ?? accessTokenRes.status
      }`,
    )
  }

  const { body: accessTokenBody } = (await accessTokenRes.json()) as { body: string }
  const accessTokenParams = new URLSearchParams(accessTokenBody)
  const accessToken = accessTokenParams.get("oauth_token")
  const accessTokenSecret = accessTokenParams.get("oauth_token_secret")
  const screenName = accessTokenParams.get("screen_name")
  const userId = accessTokenParams.get("user_id")
  console.log("accessToken", accessToken)
  console.log("accessTokenSecret", accessTokenSecret)
  console.log("screenName", screenName)
  console.log("userId", userId)

  if (!accessToken || !accessTokenSecret || !screenName || !userId) {
    throw new Error("Missing fields from access_token response")
  }

  return { accessToken, accessTokenSecret, screenName, userId }
}

/**
 * Open the Twitter authorization page in a popup window and wait for the
 * callback redirect to extract the oauth_verifier.
 */
function openTwitterPopup(oauthToken: string): Promise<{ oauthVerifier: string }> {
  return new Promise((resolve, reject) => {
    const width = 600
    const height = 700
    const left = window.screenX + (window.innerWidth - width) / 2
    const top = window.screenY + (window.innerHeight - height) / 2

    const popup = window.open(
      `${TWITTER_AUTHORIZE_URL}?oauth_token=${oauthToken}`,
      "twitter-auth",
      `width=${width},height=${height},left=${left},top=${top},scrollbars=yes`,
    )

    if (!popup) {
      reject(new Error("Failed to open popup window. Please allow popups for this site."))
      return
    }

    // Use BroadcastChannel to receive the oauth_verifier from the callback page.
    // This works even with COOP: same-origin which severs window.opener references.
    const channel = new BroadcastChannel("twitter-oauth")

    const cleanup = () => {
      channel.close()
      clearTimeout(timeout)
    }

    channel.onmessage = (event) => {
      const { oauthVerifier } = event.data ?? {}
      cleanup()
      if (!oauthVerifier) {
        reject(new Error("Missing oauth_verifier in callback"))
      } else {
        resolve({ oauthVerifier })
      }
    }

    // Timeout after 5 minutes
    const timeout = setTimeout(() => {
      cleanup()
      try {
        popup.close()
      } catch {}
      reject(new Error("Twitter sign-in timed out"))
    }, 5 * 60 * 1000)
  })
}
