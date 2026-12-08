// ESP-IDF's link arguments and environment for the binary (esp-idf-sys builds ESP-IDF itself),
// and the commit the firmware is built from (shown on the boot screen and sent in `hello`).
use std::process::Command;

fn main() {
    embuild::espidf::sysenv::output();
    let rev = Command::new("git")
        .args(["rev-parse", "--short=7", "HEAD"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "dev".into());
    println!("cargo:rustc-env=SHRIMP_BUILD={rev}");
    // Rebuild when HEAD moves (a commit or a checkout).
    if let Ok(o) = Command::new("git")
        .args(["rev-parse", "--git-dir"])
        .output()
    {
        let dir = String::from_utf8_lossy(&o.stdout).trim().to_string();
        println!("cargo:rerun-if-changed={dir}/HEAD");
        println!("cargo:rerun-if-changed={dir}/logs/HEAD");
    }
}
