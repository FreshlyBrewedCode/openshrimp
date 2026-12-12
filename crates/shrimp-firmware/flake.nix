{
  description = "OpenShrimp spike #9: ESP32-C6 bring-up in Rust (esp-idf-svc)";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-25.11";
    # ESP-IDF + Espressif's prebuilt toolchains, patched for NixOS.
    esp-dev = {
      url = "github:mirrexagon/nixpkgs-esp-dev";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    rust-overlay = {
      url = "github:oxalica/rust-overlay";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs = { self, nixpkgs, esp-dev, rust-overlay }:
    let
      system = "x86_64-linux";
      pkgs = import nixpkgs {
        inherit system;
        overlays = [ esp-dev.overlays.default (import rust-overlay) ];
        config.permittedInsecurePackages = [ "python3.13-ecdsa-0.19.1" ];
      };
      # riscv32imac-esp-espidf is a tier-3 target: nightly + rust-src, std is built with -Zbuild-std.
      rust = pkgs.rust-bin.fromRustupToolchainFile ./rust-toolchain.toml;
      # ESP-IDF v5.5.2 with one upstream fix backported (spike #155, ADR 0015): an app's
      # esp_ota_end failed to verify a large image (the app description checked on every mapped
      # chunk). See the patch; drop it with ESP-IDF v5.5.5 or later (epic #174's task 14).
      espIdf = pkgs.esp-idf-riscv.overrideAttrs (old: {
        patches = (old.patches or [ ]) ++ [ ./patches/esp-idf-4412b59933-verify-split-mmap.patch ];
      });
    in {
      devShells.${system}.default = pkgs.mkShell {
        packages = [
          rust
          espIdf # ESP-IDF v5.5.2 (+ the backported verify fix) + riscv32-esp-elf gcc; its setup hook exports IDF_PATH
          pkgs.ldproxy
          pkgs.espflash
          pkgs.llvmPackages.libclang
          pkgs.python3
        ];
        LIBCLANG_PATH = "${pkgs.llvmPackages.libclang.lib}/lib";
        # Use the ESP-IDF and tools from the environment instead of letting esp-idf-sys download them
        # (its downloaded prebuilt gcc does not run on NixOS without nix-ld).
        ESP_IDF_TOOLS_INSTALL_DIR = "fromenv";
        shellHook = ''
          export ESP_IDF_VERSION="$(cat $IDF_PATH/version.txt)"
        '';
      };
    };
}
