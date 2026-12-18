# Address screening

zk.money screens the Ethereum addresses users deposit from and withdraw to. This page covers when
the check runs and what a blocked address means.

Ethereum addresses are screened against a sanctions policy using Predicate. The check runs offchain.

The wallet you deposit from and the address you withdraw to are both screened.

The check runs as you type an address, and again when you confirm, before anything is spent. A
blocked address stops you there.

- A blocked deposit wallet reads: "This wallet can't be used to deposit. Connect a different one."
- A blocked withdrawal address reads: "This address can't receive withdrawals."
- If the service does not answer, the wallet says it could not verify the address and offers Retry.
  It does not let you continue.

The relayer applies the same policy when it finishes a withdrawal on Ethereum. A blocked address
means the relayer does not act.

The contract holds no list of addresses. The screening is a policy applied by the zk.money frontend
and the relayer.
