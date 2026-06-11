# Payment Links - TODO

~~Payment links should be modular, and each type/flavour should have its own separate contract address used for paylink verification and claiming.~~

~~This could be achieved by either having a different Aztec contract for each type (Chonk proofs), or having a different circuit for each type (UltraHonk proofs) with the vkey_hash bound to the paylink and an Aztec contract that verifies all paylinks (against their corresponding vkey_hash)~~

~~If UltraHonk circuits are used, they can be easily proven in the browser (on desktop) or on a mobile browser via an App Clip (on iOS) without needing to install the zk.money mobile app, which could then be passed to an Aztec contract (Chonk) for verification. Although I suppose Chonk proofs can also be proven in the browser or using an App Clip in the same way directly.~~

**Actually, on second thought, none of that needs to be bound in the payment link itself**, since it will be bound in the [Escrow Paylink Account](escrow-paylink-account.md) created for each payment link.

Only the interface of the [Escrow Paylink Account](escrow-paylink-account.md) needs to be standardised, with a `version` param for forward compatibility, and perhaps a `rollupVersion` to know which Aztec rollup/chain its deployed on.
It can have a `type` param, and a `commitment` param. The `type` param identifies the data structure the `commitment` hashes.


