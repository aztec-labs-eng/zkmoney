## backend

pxe.obsidion.xyz backend doc.

## Log-in to the server

```shell
ssh -i ~/.ssh/aws_pixie ubuntu@pxe.obsidion.xyz
```

Run PXE For Devnet in the server

```shell
# in pxe
aztec start --pxe --pxe.nodeUrl=http://104.198.9.75:8080 --l1-rpc-urls=[http://34.169.129.31:8545] --l1-chain-id=1337
```

If disabling proving:
```shell
export PXE_RROVER_ENABLED=none
# or
PXE_RROVER_ENABLED=none aztec start --pxe --pxe.nodeUrl=http://104.198.9.75:8080 --l1-rpc-urls=[http://34.169.129.31:8545] --l1-chain-id=1337
```


## Address Registry

upload address registry to our server

```shell
rsync -av -e "ssh -i ~/.ssh/aws_pixie" ./address-registry/ ubuntu@18.143.122.241:/home/ubuntu/address-registry
```

run script locally ( not on the server )

```shell
node --loader ts-node/esm --experimental-specifier-resolution=node --no-warnings ./index.ts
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