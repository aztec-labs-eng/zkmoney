## Testing

### How to run tests

```shell
pnpm test test/kernel.test.ts
```

#### Run mulitple PXEs

run this in terminal 1

```shell
cd ~/.aztec && docker-compose -f ./docker-compose.sandbox.yml up
```

run this in terminal 2

```shell
aztec start --port 8081 --pxe --pxe.nodeUrl=http://host.docker.internal:8080/
```

### Profiler

```shell
PROFILE=true pnpm test test/kernel.test.ts
```
