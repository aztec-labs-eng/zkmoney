# Doubler

A double-or-nothing pot shared as a zk.money link. The contract is never deployed: its address comes from its class
and keys derived from the link's secret, and its state is one private note that anyone holding the link can read.
Funds are OxideToken notes owned by the game. A drand evmnet round, checked in Noir, decides each flip.

- `contracts/doubler_contract`: the game.
- `contracts/doubler_bet`: the keyless one-time account a bet is placed from. It approves only its own bet, the stake going to the game, and transfers back to its owner.
- `contracts/mock_oxide_token`: a test stand-in with OxideToken's `transfer` interface and no enclave signatures.
- `noir/drand_bn254`: BLS (bls-bn254-unchained-on-g1) verification of a drand evmnet round.
- `noir/drand_check`: a harness to measure and prove the verifier alone.
- `ref/`: the Python reference that generates test vectors and the pairing residue witness.

Run the contract tests from `contracts/`:

```sh
aztec test --package doubler_contract && aztec test --package doubler_bet
```

This directory sits outside `packages/contracts/contracts` so `build_contracts.sh` does not pick it up yet.
