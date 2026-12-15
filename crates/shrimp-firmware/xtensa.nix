# The esp-rs compiler and its matching std sources, plus ESP-IDF 5.5.2's
# Xtensa-aware libclang for bindgen. Install only the host tools we run.
{ stdenv, fetchurl, autoPatchelfHook, zlib, libxml2_13 }:
let
  version = "1.100.0.0";
  release = "https://github.com/esp-rs/rust-build/releases/download/v${version}";
  host = "x86_64-unknown-linux-gnu";
  rustSrc = fetchurl {
    url = "${release}/rust-src-${version}.tar.xz";
    hash = "sha256-vsSi59kUwjc5H53aH1MJddkv2m+xWzx8zDBTyxFvnU4=";
  };
  clang = fetchurl {
    url = "https://github.com/espressif/llvm-project/releases/download/esp-19.1.2_20250312/libs-clang-esp-19.1.2_20250312-x86_64-linux-gnu.tar.xz";
    hash = "sha256-wTuKcxvuwMKvVvlAc8oXICyeUEfeTG5h9ePtMZ0jGWI=";
  };
in stdenv.mkDerivation {
  pname = "rust-xtensa";
  inherit version;
  src = fetchurl {
    url = "${release}/rust-${version}-${host}.tar.xz";
    hash = "sha256-Wp+tPi+ELdcnGeR+ONWNdt+44mB0xkEIPgLX9mo0Cgw=";
  };
  nativeBuildInputs = [ autoPatchelfHook ];
  buildInputs = [ stdenv.cc.cc.lib zlib libxml2_13 ];
  dontStrip = true;
  installPhase = ''
    bash ./install.sh --prefix="$out" --disable-ldconfig \
      --components=rustc,rust-std-${host},cargo,clippy-preview,rustfmt-preview
    tar -xf ${rustSrc} --strip-components=2 -C "$out" rust-src-nightly/rust-src/lib
    tar -xf ${clang} --strip-components=1 -C "$out"
  '';
}
