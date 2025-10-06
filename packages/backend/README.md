# backend

obsidion.xyz backend doc.

## Log-in to the server

```shell
ssh -i ~/.ssh/id_ed25519 ubuntu@pxe.obsidion.xyz
```

Run PXE For Devnet in the server

local

```shell
VERSION=2.0.3 aztec start --pxe --pxe.nodeUrl="https://aztec-testnet-fullnode.zkv.xyz" --l1-rpc-urls=[https://eth-sepolia.public.blastapi.io] --l1-chain-id=11155111 --rollup-version 1714840162
# PXE_PROVER_ENABLED=none
```

## Address Registry

upload address registry to our server

```shell
rsync -av -e "ssh -i ~/.ssh/id_ed25519" ./address-registry/ ubuntu@35.223.207.154:/home/ubuntu/address-registry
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
# or
tsx serve
```

## Artifact Registry

upload address registry to our server

```shell
rsync -av -e "ssh -i ~/.ssh/id_ed25519" ./artifact-registry/ ubuntu@35.223.207.154:/home/ubuntu/artifact-registry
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
rsync -av --exclude='.git' --exclude='node_modules'  --exclude='data' --exclude='.env' --exclude='*.log' -e "ssh -i ~/.ssh/id_ed25519" ./email-registry/ ubuntu@35.223.207.154:/home/ubuntu/email-registry/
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

## Nginx command

### Add a new site

```shell
cd /etc/nginx/sites-available
sudo nano default
```

### Save and reload nginx

```shell
sudo nginx -t
sudo nginx -s reload
sudo systemctl restart nginx
```

## Clean up server

### Get storage usage

```shell
ubuntu@aws-pixie:~$ df -h
Filesystem      Size  Used Avail Use% Mounted on
/dev/root        29G  9.0G   20G  33% /
...
```

### Delete a specific docker image

```shell
docker rmi <IMAGE_ID_or_NAME>
```
