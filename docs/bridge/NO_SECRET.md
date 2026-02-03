Custom L2 Token Bridge with Recipient Restriction

Goal: Build a custom Aztec L2 token bridge contract that restricts who can claim bridged tokens,
rather than relying on a secret.

How it works:

On L1: When bridging, the sender provides a hash of the intended recipient’s Aztec address
(recipient_hash) to the L1 bridge contract. On L2: The custom L2 bridge contract allows a claim only
if the hash of the claimant’s address matches recipient_hash:

assert(hash(msg.sender) == recipient_hash) Privacy:

The recipient’s address is not revealed on L1—only its hash is stored. The recipient’s address is
revealed only when they claim on L2. Privacy is preserved unless the address can be brute-forced
from the hash (unlikely with large address spaces). Trade-off:

You lose the flexibility of claim secrets (e.g., sharing with a third party), but you gain strict
recipient control.
