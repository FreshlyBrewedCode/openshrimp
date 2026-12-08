//! `shrimp-render <scenario>|all [--out DIR] [--columns N | --bands N] [--nearest] [--motion]`:
//! each scene of a shared scenario as a 480 × 480 PNG, drawn strip by strip like the device.
//! `--list` prints `<scenario> <scene> <at ms>` per scene instead (for `core-vs-lab.sh`).

use shrimp_core::raster::{Filter, Options};
use shrimp_render::*;
use std::path::PathBuf;

fn main() {
    let mut args = std::env::args().skip(1);
    let mut ids = Vec::new();
    let mut out = PathBuf::from("/tmp/openshrimp-render");
    let mut cut = Cut::Columns(32);
    let mut opts = Options::default();
    let mut motion = false;
    let mut list = false;
    while let Some(a) = args.next() {
        let mut num = |what: &str| -> i32 {
            args.next()
                .and_then(|v| v.parse().ok())
                .unwrap_or_else(|| panic!("{what} needs a number"))
        };
        match a.as_str() {
            "--out" => out = PathBuf::from(args.next().expect("--out needs a directory")),
            "--columns" => cut = Cut::Columns(num("--columns")),
            "--bands" => cut = Cut::Bands(num("--bands")),
            "--nearest" => opts.filter = Filter::Nearest,
            "--motion" => motion = true,
            "--list" => list = true,
            "all" => ids.extend(scenario_ids()),
            "-h" | "--help" => {
                println!(
                    "shrimp-render <scenario>|all [--out DIR] [--columns N | --bands N] [--nearest] [--motion] [--list]\nscenarios: {}",
                    scenario_ids().join(" ")
                );
                return;
            }
            id => ids.push(id.to_string()),
        }
    }
    if ids.is_empty() {
        eprintln!(
            "which scenario? {} (or all; --help)",
            scenario_ids().join(" ")
        );
        std::process::exit(2);
    }
    if list {
        for id in ids {
            for (i, step) in scenario(&id).iter().enumerate() {
                println!("{id} {i} {}", step.at);
            }
        }
        return;
    }
    std::fs::create_dir_all(&out).unwrap();
    for id in ids {
        let steps = scenario(&id);
        for (i, step) in steps.iter().enumerate() {
            let frame = render(&step.list(), cut, &opts);
            let path = out.join(format!("{id}-{i}.png"));
            write_png(&path, &rgb(&frame), 480, 480);
            println!("{} (at {} ms)", path.display(), step.at);
        }
        if motion {
            for (i, pair) in steps.windows(2).enumerate() {
                let frame = render(&between(&pair[0], &pair[1], 0.5), cut, &opts);
                let path = out.join(format!("{id}-{i}-{}-half.png", i + 1));
                write_png(&path, &rgb(&frame), 480, 480);
                println!("{}", path.display());
            }
        }
    }
}
