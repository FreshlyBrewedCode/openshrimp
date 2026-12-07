//! TEMPORARY until the core's rasterizer (#32) lands: the same API, drawing each strip in one
//! colour (the topmost fill under the strip's centre), so the link can be tested on the board.
//! Not a renderer: removed when the firmware is rebased onto #32.

use shrimp_core::display::{Cmd, DisplayList, PxRect};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Area {
    pub fn screen() -> Area {
        Area {
            x: 0,
            y: 0,
            w: 480,
            h: 480,
        }
    }
    pub fn columns(self, width: i32) -> impl Iterator<Item = Area> {
        let n = (self.w + width - 1) / width;
        (0..n).map(move |i| {
            let x1 = self.x + self.w - i * width;
            let x0 = (x1 - width).max(self.x);
            Area {
                x: x0,
                y: self.y,
                w: x1 - x0,
                h: self.h,
            }
        })
    }
    pub fn pixels(&self) -> usize {
        (self.w * self.h) as usize
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Options;

pub fn draw(list: &DisplayList, area: Area, buf: &mut [u16], _opts: &Options) {
    let c = PxRect {
        x: (area.x + area.w / 2) * 16,
        y: 240 * 16,
        w: 16,
        h: 16,
    };
    let mut color = 0u16;
    for cmd in &list.cmds {
        if let Cmd::Fill {
            rect, color: col, ..
        } = cmd
        {
            if rect.intersects(&c) {
                let (r, g, b) = (
                    col.r() as u32 * 31 / 255,
                    col.g() as u32 * 63 / 255,
                    col.b() as u32 * 31 / 255,
                );
                color = (((r << 11) | (g << 5) | b) as u16).to_be();
            }
        }
    }
    buf[..area.pixels()].fill(color);
}
