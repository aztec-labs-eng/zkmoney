# Account Registry

NameHash(porco_rosso_j) => stable_identifier
stable_identifier => NameHash(porco_rosso_j)

i.e.
tag => stable_identifier
stable_identifier => tag

`account.zk.money`


### Flow (Initial)
1. New account with reserved X handle
2. Create credential: Get master_secret_key and signing passkey
3. How to create the initial Account Registry entry?
	1. User proves to us that they can sign in to the X handle
	2. We sign and submit a tx to the `AccountRegistry` to initially register a tag (corresponding to the same X handle)

See also:
`ASWebAuthenticationSession` (iOS API) => User prompted with `"zk.money" Wants to Use "register.zk.money" to Sign In` to get access to Safari cookies for a domain name inside the mobile app`
![266](Pasted%20image%2020260611180941.png)

### Flow (Subsequent)
1. New account with reserved X handle
2. Create credential: WebAuthn PRF Get master_secret_key and signing passkey


`stable_identifier = H("L1_ACCOUNT_REGISTRY", tagging_sk_m)`


```
stable_identifier => {
	signers[]: (credential_id, R1Address),
	tag: NameHash(porco_rosso_j),
	l2_address: ...
	blinded_l2_address: ...
	ccip_gateway_resolver: ...,
}
```

Passkey Signature Structure:
```
signature = ECDSA-P256-SHA256( message )

message = authenticatorData || clientDataHash
          └──── 37+ bytes ──┘ └─ 32 bytes ─┘

authenticatorData (37 bytes + optional extensions):
  [ 0..32)   rpIdHash      — SHA-256 of the relying party ID (e.g. "obsidion.xyz")
  [32..33)   flags         — 1 byte: UP, UV, BE, BS, AT, ED bits
  [33..37)   signCount     — 4-byte big-endian counter (often 0 for passkeys)
  [37.. )    extensions    — optional CBOR, usually absent

clientDataHash (32 bytes):
  SHA-256( clientDataJSON )

clientDataJSON (UTF-8 bytes, spec-fixed prefix order):
  {"type":"webauthn.get","challenge":"<base64url(your bytes)>","origin":"https://...",...}
                                       └── the only part you control ──┘
```





```
const credential = await navigator.credentials.create({
  publicKey: {
    rp: {
      id: "example.com",
      name: "Example",
    },

    challenge,
    pubKeyCredParams: [
      { type: "public-key", alg: -7 }, // ES256
    ],
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "required",
    },
    extensions: {
	  prf:

    },
  },
});


navigator.credentials.get({
  publicKey: {
    rpId,
    challenge,
    allowCredentials: [{ id: credentialId, type: "public-key" }],
    extensions: {
      prf: {
        evalByCredential: {
          [base64url(credentialId)]: {
            first: salt,
          },
        },
      },
    },
  },
});




credential_id = createCredential()
credential_id = createCredential()
credential_id = createCredential()
credential_id = createCredential()


authenticate(credential_id)


```