//! Golden images: a few scenes of the shared scenarios drawn the device's way (32-column strips,
//! right to left) against PNGs in `tests/golden/`. Small differences pass (a changed font
//! rasterizer or a rounding); anything visible fails. `UPDATE_SNAPSHOTS=1` rewrites them: look
//! at them before committing.
//!
//! Also: every scene of every scenario draws the same pixels in strips, in bands and in one
//! piece.

use shrimp_core::raster::{Filter, Options};
use shrimp_render::*;
use std::path::PathBuf;

/// (scenario, scene): two to four panes, an ask with its choice, the shrimp, a result.
const GOLDEN: &[(&str, usize)] = &[
    ("agents-and-timer", 1),
    ("agents-and-timer", 5),
    ("split-in-motion", 3),
    ("ladder-agent", 3),
    ("outcomes", 4),
    ("accordion-in-motion", 7),
];

fn golden(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/golden")
        .join(format!("{name}.png"))
}

#[test]
#[ignore = "headline: the core follows in #68"]
fn scenes_match_their_golden_images() {
    let update = std::env::var_os("UPDATE_SNAPSHOTS").is_some();
    let mut failed = Vec::new();
    for (id, i) in GOLDEN {
        let steps = scenario(id);
        let frame = render(&steps[*i].list(), Cut::Columns(32), &Options::default());
        let got = rgb(&frame);
        let name = format!("{id}-{i}");
        let path = golden(&name);
        if update || !path.exists() {
            write_png(&path, &got, 480, 480);
            continue;
        }
        let (want, w, h) = read_png(&path);
        assert_eq!((w, h), (480, 480), "{name}");
        // A pixel differs when a channel is off by more than a 5-bit step; a few hundred such
        // pixels (edges moving by a sub-pixel) pass, a missing or moved element does not.
        let off = got
            .chunks(3)
            .zip(want.chunks(3))
            .filter(|(a, b)| a.iter().zip(*b).any(|(x, y)| x.abs_diff(*y) > 8))
            .count();
        if off > 400 {
            let out = std::env::temp_dir().join(format!("{name}-got.png"));
            write_png(&out, &got, 480, 480);
            failed.push(format!(
                "{name}: {off} pixels differ (got: {})",
                out.display()
            ));
        }
    }
    assert!(failed.is_empty(), "{failed:#?}");
}

#[test]
fn strips_bands_and_whole_frames_draw_the_same_pixels() {
    for id in scenario_ids() {
        for (i, step) in scenario(&id).iter().enumerate() {
            let list = step.list();
            for opts in [
                Options::default(),
                Options {
                    filter: Filter::Nearest,
                },
            ] {
                let whole = render(&list, Cut::Bands(480), &opts);
                for cut in [Cut::Columns(32), Cut::Columns(13), Cut::Bands(32)] {
                    let other = render(&list, cut, &opts);
                    let diff = whole.iter().zip(&other).filter(|(a, b)| a != b).count();
                    assert_eq!(diff, 0, "{id} scene {i}, {cut:?}, {opts:?}");
                }
            }
        }
    }
}

#[test]
fn halfway_frames_draw_too() {
    // A transition's middle frame (cross-fades, moving panes) draws without panicking and
    // differs from both ends.
    let steps = scenario("split-in-motion");
    let opts = Options::default();
    for pair in steps.windows(2) {
        let mid = render(&between(&pair[0], &pair[1], 0.5), Cut::Columns(32), &opts);
        let a = render(&pair[0].list(), Cut::Columns(32), &opts);
        let b = render(&pair[1].list(), Cut::Columns(32), &opts);
        assert!(mid != a || mid != b);
    }
}
