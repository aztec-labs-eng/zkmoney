Build env, from packages/web-wallet on the pot branch:

    VITE_NETWORK=testnet \
    VITE_CONFIG_PROFILE_URL=https://cdn.staging.zk.money/profiles/v5/current.json \
    VITE_CONFIG_EXPECTED_PROFILE_ID=staging-v5 \
    VITE_NODE_URL=https://v5.testnet.rpc.aztec-labs.com \
    npx vite build --config xcard-pot/vite.config.ts

The public node is baked because the profile's node does not answer this host.
