{
  description = "OpenShrimp: dev shell";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
  inputs.rust-overlay = {
    url = "github:oxalica/rust-overlay";
    inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs = { self, nixpkgs, rust-overlay }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin" ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system:
        f (import nixpkgs { inherit system; overlays = [ rust-overlay.overlays.default ]; }));

      # nixpkgs trails Bun upstream by a minor or two, so the shell pins the
      # official release binary rather than pkgs.bun. To bump: change `version`,
      # then refresh each hash with
      #   nix store prefetch-file --hash-type sha256 \
      #     https://github.com/oven-sh/bun/releases/download/bun-v<version>/bun-<target>.zip
      version = "1.4.2";
      targets = {
        x86_64-linux = { target = "linux-x64"; hash = "sha256-NjaPrvdSeHXV/6UuU81IAhdB8qg+tiCKjdZAaNQiqRM="; };
        aarch64-linux = { target = "linux-aarch64"; hash = "sha256-VDKLvC2cjgyfiSxUTWbFeoO4QTnjSQnl7oF1jxrI/ac="; };
        x86_64-darwin = { target = "darwin-x64"; hash = "sha256-gFINfhdSYwjJGF0mFnmsbSd5jTgDoOn3/5Ehq4r/sBI="; };
        aarch64-darwin = { target = "darwin-aarch64"; hash = "sha256-kJh6OhbX21VtiGrD1VHnttPt8KHPQ6yu1iLoZ2vh0S8="; };
      };

      mkBun = pkgs:
        let spec = targets.${pkgs.stdenv.hostPlatform.system};
        in
        pkgs.stdenv.mkDerivation {
          pname = "bun";
          inherit version;

          src = pkgs.fetchurl {
            url = "https://github.com/oven-sh/bun/releases/download/bun-v${version}/bun-${spec.target}.zip";
            inherit (spec) hash;
          };

          nativeBuildInputs = [ pkgs.unzip ]
            ++ pkgs.lib.optional pkgs.stdenv.hostPlatform.isLinux pkgs.autoPatchelfHook;
          buildInputs = pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [ pkgs.stdenv.cc.cc.lib ];

          # The release zips ship a single prebuilt executable.
          dontBuild = true;
          dontConfigure = true;
          sourceRoot = "bun-${spec.target}";

          installPhase = ''
            runHook preInstall
            install -Dm755 bun "$out/bin/bun"
            ln -s bun "$out/bin/bunx"
            runHook postInstall
          '';

          meta = {
            description = "Incredibly fast JavaScript runtime, bundler, transpiler and package manager";
            homepage = "https://bun.sh";
            mainProgram = "bun";
            platforms = builtins.attrNames targets;
            sourceProvenance = [ pkgs.lib.sourceTypes.binaryNativeCode ];
          };
        };
    in
    {
      packages = forAllSystems (pkgs: {
        bun = mkBun pkgs;
        default = mkBun pkgs;
      });

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell {
          packages = [
            (mkBun pkgs)
            pkgs.nodejs_24 # Astro CLI
            pkgs.espeak-ng # Spoken replies use the phonemizer as a separate program.
            # Channel, components and targets come from rust-toolchain.toml, so
            # the shell and anything else reading that file stay in step.
            (pkgs.rust-bin.fromRustupToolchainFile ./rust-toolchain.toml)
            pkgs.wasm-bindgen-cli
            # wasm-opt, for the WebAssembly build of shrimp-link (`bun run link:build`).
            pkgs.binaryen
            pkgs.cargo-watch
            # The hub's launcher is POSIX sh (packages/hub/launcher/launcher.sh): the gate lints it,
            # and its tests run it under dash as well as sh.
            pkgs.shellcheck
            pkgs.dash
          ];

          # Voice (epic #102): sherpa-onnx's prebuilt Node addon links libstdc++, which NixOS has
          # on no default path. The hub hands this to its speech worker's LD_LIBRARY_PATH only
          # (never its own). Nothing new to fetch: the shell's C compiler already brings it.
          OPENSHRIMP_VOICE_LIBRARY_PATH =
            pkgs.lib.optionalString pkgs.stdenv.hostPlatform.isLinux "${pkgs.stdenv.cc.cc.lib}/lib";

          shellHook = ''
            echo "openshrimp devshell: bun $(bun --version), $(rustc --version)"
          '';
        };
      });

      formatter = forAllSystems (pkgs: pkgs.nixpkgs-fmt);
    };
}
