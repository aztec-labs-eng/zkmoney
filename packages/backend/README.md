## backend

pxe.obsidion.xyz backend doc.

## Log-in to the server

```shell
ssh -i ~/.ssh/aws_pixie ubuntu@pxe.obsidion.xyz
```

Run PXE For Devnet in the server

via https://pxe.obsidion.xyz

```shell
VERSION=0.85.0-alpha-testnet.2 aztec start --pxe --pxe.nodeUrl=http://localhost:8003 --l1-rpc-urls=[https://eth-sepolia.public.blastapi.io] --l1-chain-id=11155111
# PXE_PROVER_ENABLED=none
```

local

```shell
VERSION=0.85.0-alpha-testnet.2 aztec start --pxe --pxe.nodeUrl=https://registry.obsidion.xyz/node --l1-rpc-urls=[https://eth-sepolia.public.blastapi.io] --l1-chain-id=11155111
# PXE_PROVER_ENABLED=none
```


## Address Registry

upload address registry to our server

```shell
rsync -av -e "ssh -i ~/.ssh/aws_pixie" ./address-registry/ ubuntu@18.143.122.241:/home/ubuntu/address-registry
```

run script locally ( not on the server )

```shell
# node --loader ts-node/esm --experimental-specifier-resolution=node --no-warnings ./index.ts
pnpm test index.test.ts
```

### run the script on the server

```shell
# start tmux session
tmux new -s address
# run the script
node --loader ts-node/esm --experimental-specifier-resolution=node --no-warnings ./serve.ts
```

## Artifact Registry

upload address registry to our server

```shell
rsync -av -e "ssh -i ~/.ssh/aws_pixie" ./artifact-registry/ ubuntu@18.143.122.241:/home/ubuntu/artifact-registry
```

### run the script on the server

```shell
# in artifact-registry
pnpm i
# start tmux session
tmux new -s artifact
# run the script
node --loader ts-node/esm --experimental-specifier-resolution=node --no-warnings ./index.ts
```

## Email Registry

upload email registry to our server

```shell
rsync -av --exclude='.git' --exclude='node_modules'  --exclude='data' --exclude='*.log' -e "ssh -i ~/.ssh/aws_pixie" ./email-registry/ ubuntu@18.143.122.241:/home/ubuntu/email-registry/
```

### run the script on the server

```shell
# in email-registry

# install dependencies
bun install
# start tmux session
tmux new -s email
# run the script
bun run app.ts
```

## See server logs

```shell
tmux a -t email # or address or artifact
```

## Check tmux sessions
```shell
tmux ls
```