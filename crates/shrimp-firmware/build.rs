// ESP-IDF's link arguments and environment for the binary (esp-idf-sys builds ESP-IDF itself).
//
// Nothing about the build goes into the image: no version, no commit, no time (ADR 0015, 5.4).
// What an image is, its signed manifest says; the firmware shows its own SHA-256.
fn main() {
    embuild::espidf::sysenv::output();
}
