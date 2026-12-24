{
  description = "ShrimpOS for the ESP32-C6 and ESP32-S3";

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
      espIdf = idf: idf.overrideAttrs (old: {
        patches = (old.patches or [ ]) ++ [ ./patches/esp-idf-4412b59933-verify-split-mmap.patch ];
      });
      xtensa = pkgs.callPackage ./xtensa.nix { };
      # The S3's Tailscale client (ADR 0019): pinned, patched, built as extra ESP-IDF components.
      tailnet = pkgs.callPackage ./tailnet/microlink.nix { };
      firmwareShell = { compiler, idf, libclang, target, mcu, components ? null }: pkgs.mkShell {
        packages = [
          compiler
          (espIdf idf)
          pkgs.ldproxy
          pkgs.espflash
          libclang
          pkgs.python3
        ];
        LIBCLANG_PATH = "${libclang}/lib";
        CARGO_BUILD_TARGET = target;
        MCU = mcu;
        # Use the ESP-IDF and tools from the environment instead of letting esp-idf-sys download them
        # (its downloaded prebuilt gcc does not run on NixOS without nix-ld).
        ESP_IDF_TOOLS_INSTALL_DIR = "fromenv";
        shellHook = ''
          export ESP_IDF_VERSION="$(cat $IDF_PATH/version.txt)"
          # Always set or unset, so neither board's build sees the other's (or an outer shell's).
          ${if components == null
            then "unset ESP_IDF_SYS_EXTRA_COMPONENTS_FILE SHRIMP_NOTICES"
            else ''
              export ESP_IDF_SYS_EXTRA_COMPONENTS_FILE=${components}/components.toml
              # Its licences' notices, for CI to put next to the image.
              export SHRIMP_NOTICES=${components}/shrimp_tailnet/LICENSES.txt
            ''}
        '';
      };
    in {
      devShells.${system} = rec {
        default = c6;
        c6 = firmwareShell {
          compiler = rust;
          idf = pkgs.esp-idf-riscv;
          libclang = pkgs.llvmPackages.libclang.lib;
          target = "riscv32imac-esp-espidf";
          mcu = "esp32c6";
        };
        s3 = firmwareShell {
          compiler = xtensa;
          idf = pkgs.esp-idf-xtensa;
          libclang = xtensa;
          target = "xtensa-esp32s3-espidf";
          mcu = "esp32s3";
          components = tailnet;
        };
      };
    };
}
