//! `pairing <out-dir> [name]`: what the firmware shows while it has no hub's scene, through
//! its own mapping (`screens.rs`, `screens::moment`): every [`Why`] the board can be in (#132,
//! design round 7: #147), as the board draws it. One PNG per case and `board.png`. The splash's
//! and the pairing moment's design states are in `--bin splash`.

#[allow(dead_code)]
#[path = "../../../shrimp-firmware/src/screens.rs"]
mod screens;

use screens::{Ctx, Moment, Why};
use shrimp_core::display::{compose, DisplayList};
use shrimp_core::font::FontMeasure;
use shrimp_core::raster::{Area, Options};
use shrimp_core::splash::Qr;
use shrimp_render::{render, rgb, write_png, Cut};

const ADDRESS: &str =
    "openshrimp:pair?v=1&k=11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo&s=AAECAwQFBgcICQoLDA0ODw";

fn main() {
    let out = std::path::PathBuf::from(std::env::args().nth(1).expect("pairing <out-dir> [name]"));
    let only = std::env::args().nth(2);
    std::fs::create_dir_all(&out).unwrap();
    let m = FontMeasure;
    let qr = Qr::encode(ADDRESS).unwrap();
    let hub = "OpenShrimp hub".to_string();
    let code = Why::PairCode(screens::Code(*b"481516"), hub.clone());
    let base = Ctx {
        hub: Some("studio"),
        qr: Some(&qr),
        ..Ctx::default()
    };
    let all: Vec<(&str, Why, Ctx)> = vec![
        ("wifi", Why::Wifi, base.clone()),
        ("hub", Why::Hub, base.clone()),
        (
            "hub-not-pinned",
            Why::Hub,
            Ctx {
                hub: None,
                ..base.clone()
            },
        ),
        (
            "hub-asleep",
            Why::Hub,
            Ctx {
                asleep: Some(Some("14:32".into())),
                ..base.clone()
            },
        ),
        ("not-set-up", Why::NotSetUp, base.clone()),
        (
            "looking",
            Why::Looking("21fe-31df-a154".into()),
            base.clone(),
        ),
        ("asking", Why::Asking, base.clone()),
        ("code", code.clone(), base.clone()),
        (
            "code-2-of-3",
            code.clone(),
            Ctx {
                failures: 1,
                ..base.clone()
            },
        ),
        (
            "code-larger",
            code.clone(),
            Ctx {
                large: true,
                ..base.clone()
            },
        ),
        ("checking", Why::Checking(hub.clone()), base.clone()),
        ("paired", Why::Paired(hub.clone()), base.clone()),
        ("wrong-1", Why::PairFailed(1), base.clone()),
        ("wrong-3", Why::PairFailed(3), base.clone()),
        ("paused", Why::PairStopped, base.clone()),
        ("cant-verify", Why::CantVerify(hub.clone()), base.clone()),
        ("too-old", Why::TooOld, base.clone()),
        ("refused", Why::Refused("version".into()), base.clone()),
        ("other-hub", Why::OtherHub, base.clone()),
        (
            "sign-in-failed",
            Why::SignInFailed("21fe-31df-a154".into()),
            base.clone(),
        ),
    ];
    let lists: Vec<(&str, DisplayList)> = all
        .iter()
        .filter(|(name, ..)| only.as_deref().is_none_or(|o| o == *name))
        .map(|(name, why, ctx)| {
            let l = match screens::moment(why, ctx) {
                Moment::Plain(w) => {
                    let l = screens::no_hub(&w);
                    compose(
                        &l.frame,
                        &|id| (id == l.widget.id).then_some(&l.widget),
                        0,
                        &m,
                    )
                }
                mo => screens::moment_list(&mo),
            };
            (*name, l)
        })
        .collect();
    let s = Area::screen();
    let (sw, sh) = (s.w as usize, s.h as usize);
    let (across, gap) = (4usize.min(lists.len()), 16usize);
    let rows = lists.len().div_ceil(across);
    let (bw, bh) = (across * (sw + gap) + gap, rows * (sh + gap) + gap);
    let mut board = vec![0x44u8; bw * bh * 3];
    for (i, (name, l)) in lists.iter().enumerate() {
        let px = rgb(&render(l, Cut::Columns(48), &Options::default()));
        write_png(&out.join(format!("{name}.png")), &px, sw as u32, sh as u32);
        let (ox, oy) = (
            gap + (i % across) * (sw + gap),
            gap + (i / across) * (sh + gap),
        );
        for y in 0..sh {
            let at = ((oy + y) * bw + ox) * 3;
            board[at..at + sw * 3].copy_from_slice(&px[y * sw * 3..(y + 1) * sw * 3]);
        }
    }
    let path = out.join("board.png");
    write_png(&path, &board, bw as u32, bh as u32);
    println!("{} screens -> {}", lists.len(), path.display());
}
