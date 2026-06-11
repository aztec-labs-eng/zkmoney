# Payment Links (Mike Update)


Since Apple/Google host their currently valid JWKS at https://appleid.apple.com/auth/keys and https://www.googleapis.com/oauth2/v3/certs (feel free to check them out), there needs to be a way to store these onchain. These will be stored in a Registry contract on L2, and updated by sending a Nitro Enclave attestation and assertion (locked to a specific PCR0) that proves the current valid at those URLs (allowing anyone to run the enclave and post an update to the registry). A payment link should also commit to the registry address and registry id/name/entry that contains the JWKS whitelist for Apple/Google to use as the trust anchor



The Registry will support SubRegistries (like a JWKS Registry) that encode specific access/update rules. In this case, it will allow updating the H(iss) => (



Here's how a Google JWT looks:

```
{
  "alg" : "RS256",
  "kid" : "7b021671ede90ee5a375c022a523d490181a2c9d",
  "typ" : "JWT"
}
{
  "hd" : "aztec-labs.com",
  "nbf" : 1780911551,
  "nonce" : "not_provided",
  "picture" : "https:\/\/lh3.googleusercontent.com\/a\/ACg8ocI8UusJzHEHk7xmhprBRzlo6AygH482ID0oj_j6ZmKDOtNfghIX=s96-c",
  "exp" : 1780915451,
  "sub" : "102212111106141433401",  
  "iat" : 1780911851,
  "email" : "michael@aztec-labs.com",
  "email_verified" : true,
  "name" : "Michael Elliot",
  "given_name" : "Michael",
  "family_name" : "Elliot",
  
  "iss" : "https:\/\/accounts.google.com",
  "aud" : "216296035834-k1k6qe060s2tp2a2jam4ljdcms00sttg.apps.googleusercontent.com",
}
```

And an Apple one:
header:
```
{
  "kid" : "5RFOSiNIUm",
  "alg" : "RS256"
}
{
  "iat" : 1780912790,
  "sub" : "000001.abcdef0123456789abcdef0123456789.0807",
  "exp" : 1780999190,
  "email" : "michael@aztec-labs.com",
  "email_verified" : true,
  
  "iss" : "https://appleid.apple.com",
  "aud" : "com.medium",
}
```

# OpenID Connect

## Authentication Flow

The usual expectation is:

1. You trust the **issuer**: `iss`
2. You fetch its `.well-known/openid-configuration`
3. You read `jwks_uri`
4. You fetch the JWKS over HTTPS
5. You select the public key by JWT header `kid`
6. You verify the JWT signature


allowed_issuers => [
	google_iss => [1: "aud1", 2: "aud2", 3: "aud3", 4: "aud4"],
	apple_iss => [1: "aud1", 2: "aud2", 3: "aud3", 4: "aud4"],
]


# TODO

Bind to X handle flavour payment link should include (and bind to) a verifier contract address (that can be responsible for verifying using e.g. zkTLS via Primus or whatever is used)
Perhaps the actual verifier contract address should be specified for ALL flavours so it can be modular, or the vkey_hash (of UltraHonk proof) specified in paylink and bound to. Then UltraHonk proof could be proven in browser (claimed in browser) and an L2 relayer can submit it to L2

# Prompts

Run this design past the Brave article. https://brave.com/blog/zklogin/


# Questions

Legal differences here?
