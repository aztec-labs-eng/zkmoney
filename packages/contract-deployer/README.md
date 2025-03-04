## contract deployer

this is the script that automatically deploys necessary contracts for https://obsidion.vercel.app
such as webauthn module and token contracts.

### run

```shell
node --loader ts-node/esm --experimental-specifier-resolution=node --no-warnings ./index.ts
```

### update

```shell
rsync -av --exclude='.git' --exclude='node_modules' --exclude='*.log' -e "ssh -i ~/.ssh/aws_pixie" ./ ubuntu@13.212.14.44:/home/ubuntu/contract-deployer
```

## On the PXE server

```shell
aztec-up 0.XX.X
sudo cd ~/contract-deployer && pnpm i && ./scripts/run-pxe.sh
```

### Free up space

```shell
docker ps -a -q | xargs -r docker rm
docker images -a -q | xargs -r docker rmi -f
```
