---
title: Google Sign-In on iOS
---
# Google Sign-In on iOS

## Overview

The mobile app uses `react-native-app-auth` for Google OAuth on iOS. Sign-in runs through the OAuth authorization-code flow via `authorize()` (a browser-based redirect), not a native One Tap sheet.

## Client IDs

The mobile authorization request uses one Google OAuth iOS client ID:

| Client ID | Type | Purpose |
|-----------|------|---------|
| `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` | iOS | Passed to `authorize()` as `clientId`. Becomes the JWT `aud` claim. |

The mobile code does not pass a separate `webClientId` to `authorize()`, so the returned `idToken` has `aud` = the iOS client ID. That audience must be allowed by `OidcKeyRegistry` for verification to pass.

Deployment supports multiple Google audiences because other clients can receive tokens for the same paylink flow. Set the backend `GOOGLE_CLIENT_ID` (or its network-specific override) to a comma-separated list, normally the iOS and web OAuth client IDs:

```dotenv
GOOGLE_CLIENT_ID=<ios-client-id>,<web-client-id>
```

The deployer trims and deduplicates the list, hashes each client ID, and registers every audience with `OidcKeyRegistry.add_aud`. To add an audience to an already deployed registry, run the OIDC JWK cron package's `script:update-aud` command.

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
  useNonce: true,
  additionalParameters: {
    nonce: nonceData.nonce,
    ...(emailHint ? { login_hint: emailHint } : {}),
  },
})
```

The returned `result.idToken` is the JWT consumed by the claim flow.

## Nonce Handling

The custom `nonce` is passed through `additionalParameters`, but `useNonce` must remain `true`. On iOS, RNAppAuth resolves the request nonce only when `useNonce` is true and always removes `nonce` from the remaining additional parameters. Setting `useNonce: false` therefore sends no nonce at all: Google omits the `nonce` claim and the zkJWT circuit fails while reading that claim.

```typescript
const result = await authorize({
  // ...
  useNonce: true,
  additionalParameters: {
    nonce: nonceData.nonce,
    ...(emailHint ? { login_hint: emailHint } : {}),
  },
})
```

Google passes the nonce through into the identity token's `nonce` claim. The Noir contract verifies:

```
jwt.nonce == poseidon2Hash([nonce_preimage, sender_address])
```

The nonce is computed via `PaylinkService.computeNonce(preimage, address)` using `@zkpassport/poseidon2` (matches Noir stdlib's Poseidon2::hash).

`login_hint` preselects the paylink's locked email address in Google's account chooser. It is a UX hint only: the returned token's email commitment is still checked before the claim can proceed.

## OIDC Key Registry Interaction

`OidcKeyRegistry` is provider-agnostic:

- **JWK allowlist**: Google's RSA signing keys (fetched from `googleapis.com/oauth2/v3/certs`). These are Google's keys, not ours. `JWKSyncService` handles this automatically.
- **AUD allowlist**: Hashes of allowed client IDs. Every supported OAuth client ID must be registered with `add_aud`.

Because the iOS client ID is the only `clientId` passed to the mobile `authorize()` call, the mobile JWT's `aud` is the iOS client ID. The comma-separated deployment setting lets that iOS audience coexist with the web audience in the same registry.

## Dependencies

- `react-native-app-auth` (`^8.1.0`) in `wallet-mobile/package.json`
- Requires `pod install` after adding (native module)
