//! `pairing <out.png>`: the firmware's pairing screens (#132, `screens.rs`) as the device draws
//! them, one board (four across): the code, "Checking", "Paired", "Pairing failed" (a new code
//! follows, the third, press to try again), "Looking for a hub", "Can't verify the hub", "Hub
//! too old". Plain until design round 7; for looking at them on the host.

#[allow(dead_code)]
#[path = "../../../shrimp-firmware/src/screens.rs"]
mod screens;

use screens::Why;
use shrimp_core::display::{compose, DisplayList};
use shrimp_core::font::FontMeasure;
use shrimp_core::raster::{Area, Options};
use shrimp_render::{render, rgb, write_png, Cut};

const ACROSS: usize = 4;

fn main() {
    let out = std::env::args().nth(1).expect("pairing <out.png>");
    let only = std::env::args().nth(2);
    let m = FontMeasure;
    let hub = "OpenShrimp hub".to_string();
    let all = [
        (
            "code",
            Why::PairCode(screens::Code(*b"481516"), hub.clone()),
        ),
        (
            "code-zeros",
            Why::PairCode(screens::Code(*b"007300"), hub.clone()),
        ),
        ("checking", Why::Checking(hub.clone())),
        ("paired", Why::Paired(hub.clone())),
        ("failed", Why::PairFailed { last: false }),
        ("failed-last", Why::PairFailed { last: true }),
        ("stopped", Why::PairStopped),
        ("looking", Why::Looking("21fe-31df-a154".into())),
        ("cant-verify", Why::CantVerify(hub.clone())),
        ("too-old", Why::TooOld),
    ];
    let lists: Vec<DisplayList> = all
        .iter()
        .filter(|(name, _)| only.as_deref().is_none_or(|o| o == *name))
        .map(|(_, why)| {
            let l = screens::no_hub(why);
            compose(
                &l.frame,
                &|id| (id == l.widget.id).then_some(&l.widget),
                0,
                &m,
            )
        })
        .collect();
    let s = Area::screen();
    let (sw, sh) = (s.w as usize, s.h as usize);
    let gap = if lists.len() == 1 { 0 } else { 16 };
    let across = ACROSS.min(lists.len());
    let rows = lists.len().div_ceil(across);
    let (bw, bh) = (across * (sw + gap) + gap, rows * (sh + gap) + gap);
    let mut board = vec![0x44u8; bw * bh * 3];
    for (i, l) in lists.iter().enumerate() {
        let px = rgb(&render(l, Cut::Columns(48), &Options::default()));
        let (ox, oy) = (
            gap + (i % across) * (sw + gap),
            gap + (i / across) * (sh + gap),
        );
        for y in 0..sh {
            let at = ((oy + y) * bw + ox) * 3;
            board[at..at + sw * 3].copy_from_slice(&px[y * sw * 3..(y + 1) * sw * 3]);
        }
    }
    write_png(std::path::Path::new(&out), &board, bw as u32, bh as u32);
    println!("{} screens -> {out}", lists.len());
}
