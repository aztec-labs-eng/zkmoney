# [Obsidion] Per-device Registration Exploration

## Overview: Per-Device Limitation

See:
[Apple Developer - Accessing and modifying per-device data](https://developer.apple.com/documentation/devicecheck/accessing-and-modifying-per-device-data)

Apple provides an API (via `DCDevice`) that allows generation of a **temporary device token**. This
token, when sent to our server, is resolvable by Apple to a specific device, but is encrypted such
that only Apple can decrypt it.

**Key points:**

- **No permanent device identifier is given.** Apple deliberately prevents tracking.
- **Two bits of device-scoped state** can be set and fetched via the API using the device token, but
  without revealing which device it is.

We leverage one of these bits to record that a device has been registered. This enables a robust
per-device registration process.

---

## High-level Registration Flow

1. **Install:** User downloads the app.
2. **Key Generation:** Master key is generated, stored in the keychain; tagging key is derived from
   this master key.
3. **Device Token:** App requests `DCDevice` to generate a temporary device token.
4. **Key Attestation:** App generates a Secure Element key pair and requests App Attest attestation
   for it.
5. **Proof Payload:** The attested key pair signs a payload containing both the temporary device
   token and the tagging public key.
6. **Send to Server:** Payload + signature are sent to a server endpoint.
7. **Attestation Verification:** Server verifies attestation chain (must check out with Apple root
   and our bundle id).
8. **Signature Check:** Server verifies payload (device token + tagging public key) against the
   assertion signature.
9. **Check Device Registration State:**
   - Server queries Apple using the device token to get the two bits.
10. **Branch on Registration Bit:**
    - **First bit is `true`**: Device already registered → error. (If user was trying to reset
      master key, they are blocked and need a new device.)
    - **First bit is `false`**: Fresh device, so:
      1. **Tagging public key is already registered?**
         - Yes: No further action needed. Return "empty" success response.
         - No: Register device; server crafts & signs payload containing tagging public key and
           sends it to device.
11. **On-chain Registration:**
    - App submits signed payload + signature to the on-chain portal to register tagging public key.
    - Portal:
      1. Checks signature against payload; ensures it's signed by server's keypair.
      2. If valid, marks tagging public key as registered (simple mapping).
12. **Withdrawals:**
    - User generates a proof of knowledge of their tagging **private key** (e.g., UltraHonk proof)
      for withdrawal.
    - Portal:
      1. Checks withdrawal amount vs per-tagging-public-key limit; authorizes below limit, otherwise
         reverts.
      2. Sends tokens to user's L1 address and records withdrawal total for that tagging public key
         (with timestamp, to track limits).

---

## Notes

- **Phone loss:** If user loses their phone but retains access to their Apple account, they can
  recover their master key from keychain.
  - When registering their replacement device, the server detects the tagging public key as already
    registered and simply responds with success (no new registration).
- **Master Key Reset:** Requires getting a new phone.
- **Multi-device Usage:** Using the same master key and tagging key on several devices means the
  per-user withdrawal limit is pooled across all those devices.
- **App Attest:** Used at registration to block jailbroken (insecure) devices; the server will
  reject any device (registered or not) that cannot provide a valid App Attestation and assertion.
