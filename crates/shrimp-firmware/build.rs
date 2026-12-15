// ESP-IDF's link arguments and environment for the binary (esp-idf-sys builds ESP-IDF itself).
//
// Nothing about the build goes into the image: no version, no commit, no time (ADR 0015, 5.4).
// What an image is, its signed manifest says; the firmware shows its own SHA-256.
//
// A release build (`SHRIMP_RELEASE=1`) must not trust the TEST release key: it fails here with
// the feature `insecure-test-release-key` on (`--no-default-features` turns it off).
fn main() {
    println!("cargo:rerun-if-env-changed=SHRIMP_RELEASE");
    let release = std::env::var("SHRIMP_RELEASE").is_ok_and(|v| v == "1");
    if release && std::env::var_os("CARGO_FEATURE_INSECURE_TEST_RELEASE_KEY").is_some() {
        panic!(
            "SHRIMP_RELEASE=1: a release must not trust the TEST release key \
             (feature insecure-test-release-key); build with --no-default-features"
        );
    }
    println!("cargo:rustc-check-cfg=cfg(esp32s3)");
    println!("cargo:rustc-check-cfg=cfg(esp32c6)");
    embuild::espidf::sysenv::output();
}
