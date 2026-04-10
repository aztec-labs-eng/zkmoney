## Testing

### Run All Tests

```shell
AZTEC_VERSION=2.0.3 ./run-tests.sh
```

if exclude certain tests

```shell
AZTEC_VERSION=2.0.3 ./run-tests.sh --exclude-contract-service --exclude-zk-passport --use-local-artifacts
```

### Available Options

- `--exclude-contract-service`: Skip contract service tests (also skips testnet PXE)
- `--exclude-zk-passport`: Skip zkPassport tests
- `--use-local-artifacts`: Use local contract artifacts instead of remote ones
- `--use-remote-artifacts`: Use remote contract artifacts (default)

### Debugging Docker Issues

If you encounter Docker networking issues, run with verbose mode:

```shell
AZTEC_VERSION=2.0.3 ./run-tests.sh
```

### Run Individual Tests

```shell
pnpm test test/obsidion.test.ts
```

#### Run mulitple PXEs

run this in terminal 1

```shell
VERSION=2.0.3 aztec start --sandbox
```

run this in terminal 2

```shell
VERSION=2.0.3 aztec start --port 8081 --pxe --pxe.nodeUrl=http://host.docker.internal:8080/ --pxe.proverEnabled false
```
