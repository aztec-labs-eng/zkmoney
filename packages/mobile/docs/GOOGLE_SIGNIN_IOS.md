# Google Sign-In on iOS (Native)

## Overview

The mobile app uses `@react-native-google-signin/google-signin` for native Google Sign-In on iOS. This provides the native Google One Tap sheet instead of a browser redirect.

## Client IDs

Two Google OAuth client IDs are used:

| Client ID | Type | Purpose |
|-----------|------|---------|
| `EXPO_PUBLIC_GOOGLE_CLIENT_ID` | Web | JWT `aud` claim. Registered in email registry. Used by SDK/backend for verification. |
| `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` | iOS | Passed to Google's iOS SDK to authenticate the app. Does NOT appear in JWT. |

### Why two client IDs?

`@react-native-google-signin` accepts both `iosClientId` and `webClientId`:

```typescript
GoogleSignin.configure({
  iosClientId: GOOGLE_IOS_CLIENT_ID,   // Required for iOS SDK to work
  webClientId: GOOGLE_CLIENT_ID,        // JWT aud = this value
  scopes: ["openid", "email"],
})
```

When `webClientId` is set, the returned `idToken` has `aud = webClientId`. This matches the aud already registered in the email registry contract, so no contract updates are needed.

### Alternative: iOS-only client ID

You can drop `webClientId` and use only the iOS client ID. In that case:
- JWT `aud` = iOS client ID
- You must register the iOS client ID's aud hash in the email registry: `add_aud(hash(ios_client_id))`
- Cleaner (aud matches the actual requesting client), but requires a contract call

## Google Cloud Console Setup

1. Go to [console.cloud.google.com/apis/credentials](https://console.cloud.google.com/apis/credentials)
2. Select the existing project (same one that owns the web client ID)
3. **Create Credentials** > **OAuth client ID** > **iOS**
4. Bundle ID: `xyz.obsidion.mobile`
5. Copy the client ID and set it as `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` in `.env`

No additional APIs need to be enabled. The OAuth consent screen is shared with the web client.

## Nonce Handling

The native Google Sign-In supports a custom `nonce` parameter:

```typescript
const response = await GoogleSignin.signIn({ nonce: computedNonce })
```

Google's iOS SDK passes the nonce as-is into the identity token's `nonce` claim. The Noir contract verifies:

```
jwt.nonce == poseidon2Hash([nonce_preimage, sender_address])
```

The nonce is computed via `PaylinkService.computeNonce(preimage, address)` using `@zkpassport/poseidon2` (matches Noir stdlib's Poseidon2::hash).

## Email Registry Interaction

The email registry contract is provider-agnostic:
- **JWK allowlist**: Google's RSA signing keys (fetched from `googleapis.com/oauth2/v3/certs`). These are Google's keys, not ours. `JWKSyncService` handles this automatically.
- **AUD allowlist**: Hashes of allowed client IDs. Only the `aud` value in the JWT needs to be registered.

The iOS client ID does NOT need to be in the email registry as long as `webClientId` is configured (JWT aud = web client ID).

## Dependencies

- `@react-native-google-signin/google-signin` in `wallet-mobile/package.json`
- Requires `pod install` after adding (native module)
- No `expo-auth-session` or `expo-crypto` needed
