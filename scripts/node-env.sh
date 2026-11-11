# Sourced by bootstrap.sh and scripts/run_test.sh: puts the .nvmrc Node.js release first on the PATH. CI3's images
# carry another release, so the first run downloads it into .test-all, checked against its SHASUMS256.txt.
nvmrc_node() {
  local root version dir os arch name tmp
  root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
  version=v$(cat "$root/.nvmrc")
  [ "$(node --version 2>/dev/null)" = "$version" ] && return
  dir=$root/.test-all/node-$version
  if [ ! -x "$dir/bin/node" ]; then
    os=$(uname -s | tr '[:upper:]' '[:lower:]')
    case $(uname -m) in
      x86_64) arch=x64 ;;
      aarch64 | arm64) arch=arm64 ;;
      *) echo "node-env: no Node.js $version build for $(uname -m)" >&2 && return 1 ;;
    esac
    name=node-$version-$os-$arch
    mkdir -p "$root/.test-all"
    tmp=$(mktemp -d "$root/.test-all/node-download.XXXXXX")
    (
      cd "$tmp" &&
        curl -fsSL "https://nodejs.org/dist/$version/$name.tar.gz" -o "$name.tar.gz" &&
        curl -fsSL "https://nodejs.org/dist/$version/SHASUMS256.txt" -o sums &&
        grep "  $name.tar.gz\$" sums > sum &&
        if command -v sha256sum > /dev/null; then sha256sum -c --quiet sum; else shasum -a 256 -c --quiet sum; fi &&
        tar -xzf "$name.tar.gz" &&
        { [ -e "$dir" ] || mv "$name" "$dir"; }
    ) || { rm -r "$tmp"; echo "node-env: could not install Node.js $version" >&2; return 1; }
    rm -r "$tmp"
  fi
  export PATH=$dir/bin:$PATH
}
nvmrc_node
