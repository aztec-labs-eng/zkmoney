## Testing

### Obsidion test

```shell
pnpm test test/obsidion.test.ts
```

### Fee Payment test

#### Run mulitple PXEs

run this in terminal 1

```shell
cd ~/.aztec && docker-compose -f ./docker-compose.sandbox.yml up
```

run this in terminal 2

```shell
aztec start --port 8081 --pxe --pxe.nodeUrl=http://host.docker.internal:8080/
```

#### Run test

```shell
pnpm test test/sponsoredDeployment.test.ts
```

```shell
pnpm test test/FeePay.test.ts
```
