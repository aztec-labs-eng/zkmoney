# Legacy SIPA recovery fixture

`legacy_sipa.json` contains the factory and deposit implementation built from Oxide commit `f421a6ffbf6cf837d35438c6148b3b06f5db0696`. It uses that commit's lockfile and Foundry configuration, solc 0.8.30, and one optimizer run. Each compiler metadata source hash was checked against the archived source and installed dependencies. The ABI contains only the constructor and factory blessing method needed by the test.

The legacy SIPA recovery tests (app-e2e's `sipa_recovery.test.ts`, front-core's `sipaRecovery.l1.test.ts` and `sipaAddress.l1.test.ts`) deploy these contracts on a local chain. The app-e2e test sends tokens to an address with no code, and uses the public legacy codecs to deploy and recover in one transaction. It also recovers a later balance from the deployed address. Keep the fixture while clients must recover deposits made under this historical protocol. Do not rebuild it from current sources.

# Resolver shared secret fixture

`resolver_shared_secret.json` pins `src/resolver_shared_secret.ts`: an operator key pair, a shared secret sealed to it under one context, and the shared secret's commitments and salts. `resolver_shared_secret.test.ts` opens the handover with the native and the browser MLKEM1024-P384 and checks each derivation. It was written once by this module and the native key generation of Node 24.22. Do not rewrite it: a change to a derivation or to the handover layout must fail the test.
