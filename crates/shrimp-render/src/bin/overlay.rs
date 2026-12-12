//! `overlay <out-dir>`: the shrimp overlay (#118) as the device draws it, against the round-5
//! boards `R5dStage` and `R5dTalkFlow`: every state over the boards' Pasta timer (listening:
//! the microphone before the first speech, the waves with speech, the cap coming; thinking; a reply that ends, one that awaits, three lines, the floor
//! of 15, a paged one on both pages; an approval, a long one; an error; the shrimp half-way up),
//! the link lost while listening; then over a split with an ask. One PNG per screen (`<name>.png`) and `board.png` (four
//! across), drawn in 48-column strips as the firmware does.

use shrimp_core::display::{compose, DisplayList};
use shrimp_core::font::FontMeasure;
use shrimp_core::frame::frame_of;
use shrimp_core::overlay::{self, message_ms, Overlay, RISE_MS};
use shrimp_core::protocol::{HubMessage, Scene, Talk, TalkState};
use shrimp_core::raster::{Area, Options};
use shrimp_core::time::{parse_timestamp, Ms};
use shrimp_core::widget::Widget;
use shrimp_render::{render, rgb, write_png, Cut};

const NOW: &str = "2026-12-04T18:00:00Z";
/// The boards' texts (`r5c-boards.cjs`, `r5d-boards.cjs`).
pub const TEXT1: &str = "Trash goes out at 7.";
pub const TEXT3: &str = "Trash goes out at 7. I set a reminder for a quarter to.";
pub const ANSWER: &str = "Pasta timer set: 12 minutes.";
pub const FLOOR: &str =
    "The pasta timer is set for twelve minutes and I will tell you when the water boils.";
pub const LONGEST: &str = "I moved the dentist to Thursday at 10, told Sam you will be late, and set a reminder for the train at 8:40 so you have time to pack the bag.";
pub const REFUSED: &str = "I can't talk over this link yet.";

fn defines() -> Vec<Widget> {
    [
        r#"{"t":"define","id":"pasta","rev":0,"status":"calm","kind":"timer","elements":[
            {"key":"value","type":"Value","props":{"text":{"$countdown":"2026-12-04T18:12:40Z"}}},
            {"key":"label","type":"Label","props":{"text":"Pasta"}},
            {"key":"detail","type":"Detail","props":{"text":"Ends at 18:52"}}]}"#,
        r#"{"t":"define","id":"docs","rev":0,"status":"needs-you","kind":"agent","since":{"$elapsed":"2026-12-04T17:59:20Z"},"elements":[
            {"key":"headline","type":"Headline","props":{"text":"Delete the dist folder?"}},
            {"key":"choice","type":"Choice","props":{"options":[{"label":"Keep","value":"keep"},{"label":"Delete","value":"delete"}]}},
            {"key":"name","type":"Label","props":{"text":"docs"}}]}"#,
    ]
    .iter()
    .map(|d| match HubMessage::parse(d) {
        Ok(HubMessage::Define(w)) => w,
        e => panic!("{e:?}"),
    })
    .collect()
}

const CALM: &str = r#"{"profile":"square-240","layout":"focus","panes":[{"widget":"pasta","size":"full","length":240,"surface":"black"}]}"#;
const SPLIT: &str = r#"{"profile":"square-240","layout":"stack","direction":"vertical","panes":[{"widget":"pasta","size":"half","length":119,"surface":"black"},{"widget":"docs","size":"half","length":119,"surface":"orange"}]}"#;

fn reply(text: &str, awaits: bool) -> Talk {
    Talk {
        awaits,
        ..Talk::with_text(TalkState::Reply, text)
    }
}

fn approval(text: &str) -> Talk {
    Talk {
        approval: Some("a1".into()),
        no: Some("No".into()),
        yes: Some("Yes".into()),
        ..Talk::with_text(TalkState::Approval, text)
    }
}

/// One screen: the overlay the hub opened in `talk` at 0, drawn at `at` ms.
struct Case {
    name: &'static str,
    scene: &'static str,
    talk: Talk,
    at: Ms,
    speech: bool,
}

fn main() {
    let out = std::path::PathBuf::from(std::env::args().nth(1).expect("overlay <out-dir>"));
    std::fs::create_dir_all(&out).unwrap();
    let widgets = defines();
    let now = parse_timestamp(NOW).unwrap();
    let m = FontMeasure;
    let up = RISE_MS;
    let paged = overlay::fit(LONGEST, &m);
    let page2 = up.max(message_ms(paged.pages[0].len()));
    let case = |name, scene, talk, at, speech| Case {
        name,
        scene,
        talk,
        at,
        speech,
    };
    let cases = [
        case("listening", CALM, Talk::of(TalkState::Listening), up, false),
        case(
            "listening-speech",
            CALM,
            Talk::of(TalkState::Listening),
            up,
            true,
        ),
        // This device's own listen 2.5 s before the hub's cap: half the bars pale (the cue).
        case(
            "listening-cap-cue",
            CALM,
            Talk::of(TalkState::Listening),
            overlay::CAP_MS - overlay::CAP_CUE_MS / 2,
            true,
        ),
        case("thinking", CALM, Talk::of(TalkState::Thinking), 1500, false),
        case("reply-ends", CALM, reply(ANSWER, false), up, false),
        case(
            "reply-awaits",
            CALM,
            reply("For how long?", true),
            up,
            false,
        ),
        case("reply-one-line", CALM, reply(TEXT1, false), up, false),
        case("reply-three-lines", CALM, reply(TEXT3, false), up, false),
        case("reply-floor-15", CALM, reply(FLOOR, false), up, false),
        case("reply-paged-1", CALM, reply(LONGEST, false), up, false),
        case("reply-paged-2", CALM, reply(LONGEST, false), page2, false),
        case(
            "approval",
            CALM,
            approval("Send it to the list?"),
            up,
            false,
        ),
        case(
            "approval-long",
            CALM,
            approval("Run the command: git push origin main --force-with-lease?"),
            up,
            false,
        ),
        case(
            "error",
            CALM,
            Talk::with_text(TalkState::Error, REFUSED),
            up,
            false,
        ),
        case(
            "error-link-lost",
            CALM,
            Talk::with_text(TalkState::Error, overlay::LINK_LOST),
            up,
            false,
        ),
        case("rising", CALM, reply(ANSWER, false), up / 2, false),
        case("over-a-split", SPLIT, reply(TEXT1, false), up, false),
        case(
            "approval-over-a-split",
            SPLIT,
            approval("Send it to the list?"),
            up,
            false,
        ),
    ];

    let mut lists: Vec<DisplayList> = Vec::new();
    for c in &cases {
        let scene = Scene::parse(c.scene).unwrap_or_else(|e| panic!("{}: {e}", c.name));
        let frame = frame_of(&scene);
        let mut l = compose(&frame, &|id| widgets.iter().find(|w| w.id == id), now, &m);
        let mut o = Overlay::default();
        if c.name == "listening-cap-cue" {
            let _ = o.begin(0);
        } else {
            let _ = o.hub(c.talk.clone(), 0, &m);
        }
        o.hear(c.speech, 0);
        if o.shows(c.at) {
            overlay::dim(&mut l);
            o.push(&mut l, c.at);
        }
        let px = rgb(&render(&l, Cut::Columns(48), &Options::default()));
        let path = out.join(format!("{}.png", c.name));
        write_png(&path, &px, 480, 480);
        println!("{}", path.display());
        lists.push(l);
    }

    let s = Area::screen();
    let (sw, sh) = (s.w as usize, s.h as usize);
    let (across, gap) = (4usize, 16usize);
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
    let path = out.join("board.png");
    write_png(&path, &board, bw as u32, bh as u32);
    println!("{} screens -> {}", lists.len(), path.display());
}
