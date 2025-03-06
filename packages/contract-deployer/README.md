## contract deployer

this is the script that automatically deploys necessary contracts for https://app.obsidion.xyz such
as webauthn module and token contracts.

## run deployment script

```shell
node --loader ts-node/esm --experimental-specifier-resolution=node --no-warnings ./index.ts
```

## upload address registry to our server

```shell
rsync -av -e "ssh -i ~/.ssh/aws_pixie" ./address-registry/ ubuntu@18.143.122.241:/home/ubuntu/address-registry
```

## run the script on the server

```shell
# in address-registry
pnpm i
# start tmux session
tmux new -s mysession
# run the script
node --loader ts-node/esm --experimental-specifier-resolution=node --no-warnings ./serve.ts
```
