---
title: Google Sign-In on iOS
---
# Google Sign-In on iOS

## Overview

The mobile app uses `react-native-app-auth` for Google OAuth on iOS. Sign-in runs through the OAuth authorization-code flow via `authorize()` (a browser-based redirect), not a native One Tap sheet.

## Client ID

A single Google OAuth iOS client ID is used:

| Client ID | Type | Purpose |
|-----------|------|---------|
| `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` | iOS | Passed to `authorize()` as `clientId`. Becomes the JWT `aud` claim. |

The code uses only the iOS client ID — there is no separate `webClientId`. Because the iOS client ID is the only `clientId` passed to `authorize()`, the returned `idToken` has `aud` = the iOS client ID. That aud hash must be registered in the email registry for verification to pass.

## Google Cloud Console Setup

1. Go to [console.cloud.google.com/apis/credentials](https://console.cloud.google.com/apis/credentials)
2. Select the existing Google Cloud project
3. **Create Credentials** > **OAuth client ID** > **iOS**
4. Bundle ID: `xyz.obsidion.mobile`
5. Copy the client ID and set it as `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` in `.env`

The iOS client ID determines the OAuth redirect URL scheme. `react-native-app-auth` routes
the authorization-code callback back to the app via a `CFBundleURLScheme` of the form
`com.googleusercontent.apps.<client-id-prefix>`, which must be registered in `Info.plist`.

## Authorization Call

Sign-in is performed with `authorize()` from `react-native-app-auth`:

```typescript
const result = await authorize({
  issuer: "https://accounts.google.com",
  clientId: GOOGLE_IOS_CLIENT_ID,
  redirectUrl: `com.googleusercontent.apps.${
    GOOGLE_IOS_CLIENT_ID.split(".")[0]
  }:/oauthredirect`,
  scopes: ["openid", "email"],
  useNonce: false,
  additionalParameters: {
    nonce: nonceData.nonce,
  },
})
```

The returned `result.idToken` is the JWT consumed by the claim flow.

## Nonce Handling

The custom `nonce` is passed through `additionalParameters` so it lands in the OAuth
authorization request as-is (`useNonce: false` disables the library's own auto-generated
nonce):

```typescript
const result = await authorize({
  // ...
  useNonce: false,
  additionalParameters: {
    nonce: nonceData.nonce,
  },
})
```

Google passes the nonce through into the identity token's `nonce` claim. The Noir contract verifies:

```
jwt.nonce == poseidon2Hash([nonce_preimage, sender_address])
```

The nonce is computed via `PaylinkService.computeNonce(preimage, address)` using `@zkpassport/poseidon2` (matches Noir stdlib's Poseidon2::hash).

## Email Registry Interaction

The email registry contract is provider-agnostic:
- **JWK allowlist**: Google's RSA signing keys (fetched from `googleapis.com/oauth2/v3/certs`). These are Google's keys, not ours. `JWKSyncService` handles this automatically.
- **AUD allowlist**: Hashes of allowed client IDs. Only the `aud` value in the JWT needs to be registered.

Because the iOS client ID is the only `clientId` passed to `authorize()`, the JWT `aud` is the iOS client ID, so its aud hash must be registered in the email registry.

## Dependencies

- `react-native-app-auth` (`^8.1.0`) in `wallet-mobile/package.json`
- Requires `pod install` after adding (native module)
