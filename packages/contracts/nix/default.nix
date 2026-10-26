# Compiles Noir contracts with the pinned Aztec toolchain's own `aztec compile`, one derivation per package. A
# package's output path is named after everything that decides its artifacts: its Nargo.toml and src/**/*.nr and
# those of every local path dependency, its git dependencies by content hash, the toolchain and the compile arguments.
# Nothing else in the repository reaches it. See docs/conventions/noir-nix-build.md.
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
    aztecToolchain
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
  updateVersions = (lib.importJSON (repo + "/package.json")).scripts.update-versions;
  pinsAgree =
    assert lib.assertMsg (lib.hasInfix "noir: v${noirVersion}\n" aztecPins)
      "nix/default.nix pins nargo ${noirVersion}, Aztec ${aztecVersion} does not";
    assert lib.assertMsg (toolchainLock.packages."node_modules/@aztec/aztec".version == aztecVersion)
      "nix/aztec-toolchain/package-lock.json does not resolve @aztec/aztec ${aztecVersion}";
    assert lib.assertMsg (builtins.match ".*--newVersion v${lib.escapeRegex aztecVersion}( .*)?" updateVersions != null)
      "nix/default.nix pins Aztec ${aztecVersion}, the root package.json does not";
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
    src = aztecToolchain;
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

  # bb's CRS, which never changes, so it adds the same store paths to every key.
  crs =
    lib.mapAttrsToList
      (name: pin: {
        inherit name;
        file = pkgs.fetchurl {
          inherit name;
          url = "https://crs.aztec-cdn.foundation/${pin.remote}";
          # A header, not --range: fetchurl's own --continue-at excludes that flag.
          curlOptsList = [
            "--header"
            "Range: bytes=0-${toString (pin.bytes - 1)}"
          ];
          inherit (pin) sha256;
        };
      })
      {
        "bn254_g1_compressed.dat" = {
          remote = "g1_compressed.dat";
          bytes = 16777216;
          sha256 = "1d03ebeb73e1a6d426e44a2ccc88b04125ca185ab9d1679817380502a723fa80";
        };
        "bn254_g2.dat" = {
          remote = "g2.dat";
          bytes = 128;
          sha256 = "01797bfc4de5a96f0e516a9ea4537d18786dc30cb991aca4274c95822b69c32f";
        };
        "grumpkin_g1_v2.flat.dat" = {
          remote = "grumpkin_g1_v2.dat";
          bytes = 4194304;
          sha256 = "64236c9455e75aeea77a94587ea607eed2e978d2609a421d66bf10bb9698b8fd";
        };
      };

  gitEntry =
    key:
    lock.gitDeps.${key}
      or (throw (
        "nargo git dependency ${key} is not in packages/contracts/nix/lock.json; "
        + "run packages/contracts/nix/update-lock.sh with the packages built with Nix"
      ));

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
