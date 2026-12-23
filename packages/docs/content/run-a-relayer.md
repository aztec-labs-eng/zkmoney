# How to run a relayer

A relayer sends the Ethereum transactions that users do not want to send themselves, so users need
no ETH. It moves deposits from deposit addresses into zk.money, sends the final transaction of each
withdrawal and claims prover tips. Each job pays the relayer a tip.

A relayer has no special role. Each transaction it sends would also succeed from a user, and it
cannot change a recipient, an amount or a tip. If no relayer acts, the user can finish the job
themselves. Anyone can run a relayer.

The relayer's code is in the zk.money repository, in `packages/backend/oxide-relayer`, and its image
is published on Docker Hub as
[`azteclabs/oxide-relayer`](https://hub.docker.com/r/azteclabs/oxide-relayer).

## Run one

You need an Ethereum RPC that supports `eth_simulateV1`, an Aztec node, an Ethereum key with ETH for
gas and a durable directory for the relayer's state.

```bash
docker run -d --name oxide-relayer \
  -v $PWD/relayer-data:/data \
  -e OXIDE_DEPLOYMENT_ENV_MANIFEST_URL=https://v6-prod.oxide.zk.money/v6/v6-prod/releases.json \
  -e OXIDE_PORTAL=0x<portal-from-the-manifest> \
  -e READ_L1_RPC_URL=https://<ethereum-rpc> \
  -e AZTEC_NODE_URL=https://<aztec-node> \
  -e OXIDE_RELAYER_SIGNER=keystore \
  -e OXIDE_RELAYER_KEYSTORE=/data/relayer.json \
  -e OXIDE_RELAYER_KEYSTORE_PASSWORD_FILE=/data/keystore-password \
  azteclabs/oxide-relayer:<version> run
```

To try it without sending transactions, set `DISABLE_SUBMISSION=true`.

## Learn more

The Oxide documentation covers the rest:

- [How relayers work](https://oxide.aztec-labs.com/relayer/): operations, deposits, withdrawals,
  prover tips and races between relayers.
- [Run a relayer](https://oxide.aztec-labs.com/relayer/run): requirements, the deployment manifest,
  every option, payout rules, early proofs and monitoring.
