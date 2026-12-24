# MicroLink, the S3's Tailscale client (ADR 0019), as an ESP-IDF component: one pinned release,
# our patch, and the small C shim `src/tailnet.rs` talks to. The result is the file esp-idf-sys
# reads the extra components from, in place of the ones in Cargo.toml (the WebSocket client is
# therefore here too; its version is locked by components_esp32s3.lock).
{ runCommand, fetchurl }:
let
  version = "2.3.0";
  src = fetchurl {
    name = "microlink-${version}.tar.gz";
    url = "https://codeload.github.com/CamM2325/microlink/tar.gz/refs/tags/v${version}";
    sha256 = "d120dc5a1d03e790c1eea3ecd8eed7ae259f209c7f7180098a1564ba62150913";
  };
in
runCommand "shrimp-tailnet-${version}" { } ''
  mkdir -p $out/microlink $out/shrimp_tailnet
  tar -xf ${src} -C $out/microlink --strip-components=3 microlink-${version}/components/microlink
  # Some of its files have CRLF line ends; the patch has none.
  find $out/microlink -type f -exec sed -i 's/\r$//' {} +
  patch -d $out/microlink -p1 --fuzz=0 --no-backup-if-mismatch < ${./microlink.patch}
  # Its only dependency is part of ESP-IDF 5. Without this file the component manager's lock
  # stays the regular build's.
  rm $out/microlink/idf_component.yml
  cp ${./shim}/* $out/shrimp_tailnet/
  # Their licences ask that the notices go with every binary copy: the shim puts them into the
  # image, CI next to it. Taken from the source as they are, so they are never out of step.
  {
    echo "ShrimpOS for the ESP32-S3 board contains this software."
    printf '\n== MicroLink ${version} (changed), https://github.com/CamM2325/microlink ==\n\n'
    cat $out/microlink/LICENSE
    printf '\n== wireguard-lwip, part of MicroLink ==\n\n'
    cat $out/microlink/components/wireguard_lwip/LICENSE
  } > $out/shrimp_tailnet/LICENSES.txt
  cat > $out/components.toml <<EOF
  [[extra_components]]
  remote_component = { name = "espressif/esp_websocket_client", version = "^1.4" }
  [[extra_components]]
  component_dirs = ["$out/microlink", "$out/shrimp_tailnet"]
  EOF
''
