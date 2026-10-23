# Compiles Noir contracts with the pinned Aztec toolchain's own `aztec compile`, one derivation per package. A
# package's output path is named after everything that decides its artifacts: its Nargo.toml and src/**/*.nr and
# those of every local path dependency, its git dependencies by content hash, the toolchain, the CRS and the compile
# arguments. Nothing else in the repository reaches it. See docs/conventions/noir-nix-build.md.
{
  # JSON list of { dir, args }: a repo-relative package directory and its `aztec compile` arguments, as
  # scripts/build_contracts.sh decides them.
  spec ? "[]",
}:
let
  inherit (import ./common.nix)
    pkgs
    lib
    repo
    lock
    aztecNpmDeps
    gitKey
    closure
    fetchGitDep
    ;

  # A fetch's store path is its name and hash, so each fetch is named after its version: a bump that misses a hash
  # fails instead of reusing the previous release's download.
  aztecVersion = "5.2.0";
  noirVersion = "1.0.0-beta.25";
  nodejs = pkgs.nodejs_24;

  # The toolchain release's own pins, and the repo's: a bump that misses one fails evaluation instead of compiling
  # with a stale compiler.
  aztecPins = builtins.readFile (
    pkgs.fetchurl {
      name = "aztec-${aztecVersion}-versions";
      url = "https://install.aztec-labs.com/${aztecVersion}/versions";
      hash = "sha256-Hv/e4+ALBeYTUfwVd5CN+XtqxpOA5G0txJRaBwdQJ80=";
    }
  );
  toolchainLock = lib.importJSON ./aztec-toolchain/package-lock.json;
  pinsAgree =
    assert lib.assertMsg (lib.hasInfix "noir: v${noirVersion}\n" aztecPins)
      "nix/default.nix pins nargo ${noirVersion}, Aztec ${aztecVersion} does not";
    assert lib.assertMsg (toolchainLock.packages."node_modules/@aztec/aztec".version == aztecVersion)
      "nix/aztec-toolchain/package-lock.json does not resolve @aztec/aztec ${aztecVersion}";
    assert lib.assertMsg (
      builtins.match ".*--newVersion v${lib.escapeRegex aztecVersion}( .*)?" (lib.importJSON (repo + "/package.json")).scripts.update-versions
      != null
    ) "nix/default.nix pins Aztec ${aztecVersion}, the root package.json does not";
    true;

  # The release aztec-up installs as internal-bin/nargo.
  nargo = pkgs.stdenv.mkDerivation {
    pname = "nargo";
    version = noirVersion;
    src = pkgs.fetchurl {
      name = "nargo-${noirVersion}-x86_64-unknown-linux-gnu.tar.gz";
      url = "https://github.com/noir-lang/noir/releases/download/v${noirVersion}/nargo-x86_64-unknown-linux-gnu.tar.gz";
      hash = "sha256-vzQQq5STOkrr0fmItnrpdMbCJ/lFbtDx5KNxa7ijD+k=";
    };
    sourceRoot = ".";
    nativeBuildInputs = [ pkgs.autoPatchelfHook ];
    buildInputs = [ pkgs.stdenv.cc.cc.lib ];
    installPhase = "install -Dm755 nargo $out/bin/nargo";
  };

  # The npm packages aztec-up installs, at the versions aztec-toolchain/package-lock.json resolves.
  aztec = pkgs.buildNpmPackage {
    pname = "aztec-toolchain";
    version = aztecVersion;
    src = ./aztec-toolchain;
    inherit nodejs;
    npmDeps = aztecNpmDeps lock.aztecToolchainNpmDeps;
    npmFlags = [ "--ignore-scripts" ];
    dontNpmBuild = true;
    nativeBuildInputs = [ pkgs.autoPatchelfHook ];
    installPhase = ''
      mkdir -p $out
      mv node_modules $out/
      autoPatchelf $out/node_modules/@aztec/bb.js/build/amd64-linux/bb
    '';
    dontFixup = true;
  };

  # The CRS bb derives verification keys from, as scripts/dev-env/bb-crs.manifest pins it.
  crs = map (
    line:
    let
      field = lib.elemAt (lib.filter (s: s != "") (lib.splitString " " line));
    in
    {
      name = field 0;
      file = pkgs.fetchurl {
        name = field 0;
        url = "https://crs.aztec-cdn.foundation/${field 1}";
        # A header, not --range: fetchurl's own --continue-at excludes that flag.
        curlOptsList = [
          "--header"
          "Range: bytes=0-${toString (lib.toInt (field 2) - 1)}"
        ];
        sha256 = field 3;
      };
    }
  ) (lib.filter (line: line != "") (lib.splitString "\n" (builtins.readFile (repo + "/scripts/dev-env/bb-crs.manifest"))));

  gitEntry =
    key:
    lock.gitDeps.${key}
      or (throw "nargo git dependency ${key} is not in packages/contracts/nix/lock.json; run packages/contracts/nix/update-lock.sh with the packages built with Nix");

  # Only the files nargo compiles: scripts/build_contracts.sh's target/ and codegen leftovers stay out of the key.
  noirSource =
    dir:
    lib.fileset.toSource {
      root = repo + "/${dir}";
      fileset = lib.fileset.unions [
        (repo + "/${dir}/Nargo.toml")
        (lib.fileset.fileFilter (file: file.hasExt "nr") (repo + "/${dir}/src"))
      ];
    };

  compile =
    { dir, args }:
    let
      graph = closure repo dir;
      gitKeys = map (x: x.key) (
        builtins.genericClosure {
          startSet = map (dep: { key = gitKey dep; }) graph.gits;
          operator = { key }: map (dep: { key = dep; }) (gitEntry key).deps;
        }
      );
    in
    assert pinsAgree;
    pkgs.stdenv.mkDerivation {
      name = "obsidion-noir-${baseNameOf dir}";
      dontUnpack = true;
      nativeBuildInputs = [
        nargo
        nodejs
      ];
      buildPhase = ''
        runHook preBuild
        export HOME="$NIX_BUILD_TOP/home"
        mkdir -p "$HOME/.bb-crs"
        ${lib.concatMapStrings (c: ''
          cp --no-preserve=mode ${c.file} "$HOME/.bb-crs/${c.name}"
        '') crs}
        # Copies, not links: the artifacts record their sources' paths, and a store path in one would drag that
        # source into the output's closure.
        ${lib.concatMapStrings (key: ''
          mkdir -p "$HOME/nargo/$(dirname ${key})"
          cp -r --no-preserve=mode ${fetchGitDep (gitEntry key)} "$HOME/nargo/${key}"
        '') gitKeys}
        ${lib.concatMapStrings (d: ''
          mkdir -p "repo/${d}"
          cp -r --no-preserve=mode ${noirSource d}/. "repo/${d}/"
        '') graph.dirs}
        cd "repo/${dir}"
        ${aztec}/node_modules/.bin/aztec compile ${lib.escapeShellArgs args}
        # The artifacts record absolute source paths (debug information only). Outside the sandbox the build
        # directory is random, so name it the way the sandbox does and the output is the same bytes either way.
        sed -i "s#$NIX_BUILD_TOP/#/build/#g" target/*.json
        runHook postBuild
      '';
      installPhase = ''
        mkdir -p $out
        cp target/*.json $out/
      '';
      dontFixup = true;
      allowedReferences = [ ];
    };

  # Each package's build, by directory.
  packages = lib.listToAttrs (map (p: lib.nameValuePair p.dir (compile p)) (builtins.fromJSON spec));
in
{
  inherit aztec nargo packages;
  # The client in-container.sh pushes builds to the Nimbus cache with.
  nimbus = pkgs.stdenv.mkDerivation (finalAttrs: {
    pname = "nimbus";
    version = "0.8.0";
    src = pkgs.fetchurl {
      name = "nimbus-${finalAttrs.version}_Linux_x86_64.tar.gz";
      url = "https://github.com/kclejeune/nimbus/releases/download/v${finalAttrs.version}/nimbus_Linux_x86_64.tar.gz";
      sha256 = "5856b481ff7d44ba839953a8e606927792939af4ef8ec5f5d77479289bafc1fe";
    };
    sourceRoot = ".";
    installPhase = "install -Dm755 nimbus $out/bin/nimbus";
    dontFixup = true;
  });
  # Each package's artifacts at <dir>/target, the way scripts/build_contracts.sh reads them.
  contracts = pkgs.linkFarm "obsidion-noir-contracts" (
    lib.mapAttrs' (dir: build: lib.nameValuePair "${dir}/target" build) packages
  );
}
