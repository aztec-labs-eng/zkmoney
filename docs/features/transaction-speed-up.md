---
title: Transaction Auto Speed Up
status: Not Implemented
---
# Transaction Auto Speed Up

If a transaction is taking too long to be included, it can be resubmitted (using the same nonce to replace the existing one) with a higher fee so that it's more likely to be chosen if block space is currently limited due to congestion.

Rather than requiring the user to resubmit a tx that is taking too long (which would be interactive and require authentication via e.g. FaceID again), after the initial transaction has finished proving, a second almost identical transaction is silently proven in the background with a higher fee, and then sent to our servers for safekeeping.

We then monitor the Aztec mempool, and if the original transaction is taking too long (e.g. longer than 10 minutes) we can broadcast the transaction with the higher fee to the network on behalf of the user to increase the chances of it succeeding in a non-interactive way (i.e. the user can send the payment, then close the app and walk away with a high guarantee of it being successful)
