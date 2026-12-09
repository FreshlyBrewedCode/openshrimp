//! `shrimp-render <scenario>|all [--out DIR] [--columns N | --bands N] [--nearest] [--motion]
//! [--snap] [--crisp] [--move I MS,MS,…]`: each scene of a shared scenario as a 480 × 480 PNG,
//! drawn strip by strip like the device, with the position dots of a focus scene as they show
//! right after a move (all of them; the lab shows a seeked scene so).
//! - `--motion`: also every transition at a quarter, half and three quarters of its time, the
//!   content morphing (`<scenario>-<i>-<i+1>-t25.png`); `--snap` draws them as before the
//!   morph (content snapping to one layout), `--crisp` with the morph's
//!   cheaper scope (no text scales).
//! - `--move I MS,…`: only the transition from scene I to I+1, at those ms into the move
//!   (`<scenario>-<I>-m<MS>.png`; for `morph-vs-lab.sh`).
//! - `--list` prints `<scenario> <scene> <at ms>` per scene instead (for `core-vs-lab.sh`).

use shrimp_core::morph::{self, Scope};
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
    let mut snap = false;
    let mut scope = Scope::All;
    let mut one: Option<(usize, Vec<u32>)> = None;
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
            "--snap" => snap = true,
            "--crisp" => scope = Scope::Crisp,
            "--move" => {
                let i = num("--move") as usize;
                let times = args.next().expect("--move I MS,MS,…");
                one = Some((
                    i,
                    times.split(',').map(|v| v.parse().expect("ms")).collect(),
                ));
            }
            "--list" => list = true,
            "all" => ids.extend(scenario_ids()),
            "-h" | "--help" => {
                println!(
                    "shrimp-render <scenario>|all [--out DIR] [--columns N | --bands N] [--nearest] [--motion] [--snap] [--crisp] [--move I MS,MS,…] [--list]\nscenarios: {}",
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
    let options = morph::Options { scope };
    if let Some((i, times)) = one {
        for id in ids {
            let steps = scenario(&id);
            let (a, b) = (&steps[i], &steps[i + 1]);
            let ms = move_ms(a, b);
            let mut m = morph(a, b, options);
            for &at in &times {
                let t = at as f32 / ms as f32;
                let mut list = if snap {
                    between(a, b, t)
                } else {
                    morph_at(&mut m, a, b, t)
                };
                with_dots(&mut list, b.dots.as_ref(), &b.frame);
                let path = out.join(format!("{id}-{i}-m{at}.png"));
                write_png(&path, &rgb(&render(&list, cut, &opts)), 480, 480);
                println!("{}", path.display());
            }
        }
        return;
    }
    for id in ids {
        let steps = scenario(&id);
        for (i, step) in steps.iter().enumerate() {
            let frame = render(&step.list_with_dots(), cut, &opts);
            let path = out.join(format!("{id}-{i}.png"));
            write_png(&path, &rgb(&frame), 480, 480);
            println!("{} (at {} ms)", path.display(), step.at);
        }
        if motion {
            for (i, pair) in steps.windows(2).enumerate() {
                let (a, b) = (&pair[0], &pair[1]);
                let mut m = morph(a, b, options);
                for t in [0.25, 0.5, 0.75] {
                    let mut list = if snap {
                        between(a, b, t)
                    } else {
                        morph_at(&mut m, a, b, t)
                    };
                    with_dots(&mut list, b.dots.as_ref(), &b.frame);
                    let frame = render(&list, cut, &opts);
                    let path = out.join(format!("{id}-{i}-{}-t{}.png", i + 1, (t * 100.0) as u32));
                    write_png(&path, &rgb(&frame), 480, 480);
                    println!("{}", path.display());
                }
            }
        }
    }
}
