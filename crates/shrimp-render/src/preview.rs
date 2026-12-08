//! The panel preview's host side: any PNG or JPEG as the 480 × 480 picture the board
//! shows. Read, cut out (`--crop`), scaled to fit and letterboxed in black; the wire format
//! itself is `shrimp_core::preview` (shared with the board).

use std::path::Path;

pub use shrimp_core::preview::SIDE;

/// An 8-bit RGB picture.
#[derive(Clone, Debug, PartialEq)]
pub struct Image {
    pub w: usize,
    pub h: usize,
    /// Row-major, 3 bytes a pixel.
    pub rgb: Vec<u8>,
}

impl Image {
    pub fn new(w: usize, h: usize, rgb: Vec<u8>) -> Image {
        assert_eq!(rgb.len(), w * h * 3);
        Image { w, h, rgb }
    }

    pub fn px(&self, x: usize, y: usize) -> [u8; 3] {
        let i = (y * self.w + x) * 3;
        [self.rgb[i], self.rgb[i + 1], self.rgb[i + 2]]
    }
}

/// Reads a PNG (any colour type and depth; alpha over black) or a JPEG (grey, RGB or CMYK).
pub fn load(path: &Path) -> Result<Image, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let what = |e: String| format!("{}: {e}", path.display());
    if bytes.starts_with(b"\x89PNG") {
        load_png(&bytes).map_err(what)
    } else if bytes.starts_with(&[0xFF, 0xD8]) {
        load_jpeg(&bytes).map_err(what)
    } else {
        Err(what("neither PNG nor JPEG".into()))
    }
}

/// Alpha over black.
fn over_black(c: u8, a: u8) -> u8 {
    ((c as u32 * a as u32 + 127) / 255) as u8
}

pub fn load_png(bytes: &[u8]) -> Result<Image, String> {
    let mut dec = png::Decoder::new(bytes);
    dec.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut r = dec.read_info().map_err(|e| e.to_string())?;
    let mut buf = vec![0; r.output_buffer_size()];
    let info = r.next_frame(&mut buf).map_err(|e| e.to_string())?;
    let buf = &buf[..info.buffer_size()];
    let rgb: Vec<u8> = match info.color_type {
        png::ColorType::Rgb => buf.to_vec(),
        png::ColorType::Rgba => buf
            .chunks(4)
            .flat_map(|p| [0, 1, 2].map(|i| over_black(p[i], p[3])))
            .collect(),
        png::ColorType::Grayscale => buf.iter().flat_map(|&v| [v; 3]).collect(),
        png::ColorType::GrayscaleAlpha => buf
            .chunks(2)
            .flat_map(|p| [over_black(p[0], p[1]); 3])
            .collect(),
        other => return Err(format!("PNG colour type {other:?} not read")),
    };
    Ok(Image::new(info.width as usize, info.height as usize, rgb))
}

pub fn load_jpeg(bytes: &[u8]) -> Result<Image, String> {
    let mut dec = jpeg_decoder::Decoder::new(bytes);
    let px = dec.decode().map_err(|e| e.to_string())?;
    let info = dec.info().ok_or("JPEG without a header")?;
    let rgb = match info.pixel_format {
        jpeg_decoder::PixelFormat::RGB24 => px,
        jpeg_decoder::PixelFormat::L8 => px.iter().flat_map(|&v| [v; 3]).collect(),
        jpeg_decoder::PixelFormat::L16 => px.chunks(2).flat_map(|v| [v[0]; 3]).collect(),
        // Plain CMYK to RGB (no colour profile): a rough look is enough for a preview.
        jpeg_decoder::PixelFormat::CMYK32 => px
            .chunks(4)
            .flat_map(|p| {
                let k = 255 - p[3] as u32;
                [0, 1, 2].map(|i| ((255 - p[i] as u32) * k / 255) as u8)
            })
            .collect(),
    };
    Ok(Image::new(info.width as usize, info.height as usize, rgb))
}

/// A rectangle of an image, `x,y,w,h` in its pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Crop {
    pub x: usize,
    pub y: usize,
    pub w: usize,
    pub h: usize,
}

impl Crop {
    pub fn parse(s: &str) -> Result<Crop, String> {
        let n: Vec<usize> = s
            .split(',')
            .map(|v| v.trim().parse::<usize>())
            .collect::<Result<_, _>>()
            .map_err(|_| format!("--crop {s}: want x,y,w,h in pixels"))?;
        match n[..] {
            [x, y, w, h] if w > 0 && h > 0 => Ok(Crop { x, y, w, h }),
            _ => Err(format!(
                "--crop {s}: want x,y,w,h in pixels, w and h above 0"
            )),
        }
    }
}

pub fn crop(img: &Image, c: Crop) -> Result<Image, String> {
    if c.x + c.w > img.w || c.y + c.h > img.h {
        return Err(format!(
            "--crop {},{},{},{} reaches past the image ({} × {})",
            c.x, c.y, c.w, c.h, img.w, img.h
        ));
    }
    let mut rgb = Vec::with_capacity(c.w * c.h * 3);
    for y in c.y..c.y + c.h {
        let row = (y * img.w + c.x) * 3;
        rgb.extend_from_slice(&img.rgb[row..row + c.w * 3]);
    }
    Ok(Image::new(c.w, c.h, rgb))
}

/// For each output index, the source indices and their weights: the average over the source
/// pixels an output pixel covers when shrinking, linear between the two nearest when growing.
fn weights(src: usize, dst: usize) -> Vec<Vec<(usize, f32)>> {
    let scale = dst as f64 / src as f64;
    (0..dst)
        .map(|o| {
            if scale < 1.0 {
                let (a, b) = (o as f64 / scale, (o + 1) as f64 / scale);
                let mut w: Vec<(usize, f32)> = (a.floor() as usize..(b.ceil() as usize).min(src))
                    .map(|i| (i, ((b.min(i as f64 + 1.0) - a.max(i as f64)) as f32)))
                    .filter(|&(_, w)| w > 0.0)
                    .collect();
                let sum: f32 = w.iter().map(|p| p.1).sum();
                w.iter_mut().for_each(|p| p.1 /= sum);
                w
            } else {
                let c = ((o as f64 + 0.5) / scale - 0.5).clamp(0.0, (src - 1) as f64);
                let i = c.floor() as usize;
                let f = (c - i as f64) as f32;
                if f == 0.0 || i + 1 >= src {
                    vec![(i, 1.0)]
                } else {
                    vec![(i, 1.0 - f), (i + 1, f)]
                }
            }
        })
        .collect()
}

/// Scaled to `w` × `h` (separable: rows, then columns).
pub fn resize(img: &Image, w: usize, h: usize) -> Image {
    if (w, h) == (img.w, img.h) {
        return img.clone();
    }
    let wx = weights(img.w, w);
    let wy = weights(img.h, h);
    // Rows first: img.h × w.
    let mut mid = vec![0f32; img.h * w * 3];
    for y in 0..img.h {
        for (x, ws) in wx.iter().enumerate() {
            for c in 0..3 {
                mid[(y * w + x) * 3 + c] = ws
                    .iter()
                    .map(|&(i, k)| img.rgb[(y * img.w + i) * 3 + c] as f32 * k)
                    .sum();
            }
        }
    }
    let mut rgb = vec![0u8; w * h * 3];
    for (y, ws) in wy.iter().enumerate() {
        for x in 0..w {
            for c in 0..3 {
                let v: f32 = ws.iter().map(|&(i, k)| mid[(i * w + x) * 3 + c] * k).sum();
                rgb[(y * w + x) * 3 + c] = v.round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    Image::new(w, h, rgb)
}

/// Scaled to fit the 480 × 480 panel (aspect kept), centred, letterboxed in black. A board of
/// one device screen (240 design units = 480 px) goes through untouched.
pub fn fit(img: &Image) -> Image {
    let s = (SIDE as f64 / img.w as f64).min(SIDE as f64 / img.h as f64);
    let w = ((img.w as f64 * s).round() as usize).clamp(1, SIDE);
    let h = ((img.h as f64 * s).round() as usize).clamp(1, SIDE);
    let scaled = resize(img, w, h);
    let (x0, y0) = ((SIDE - w) / 2, (SIDE - h) / 2);
    let mut rgb = vec![0u8; SIDE * SIDE * 3];
    for y in 0..h {
        let to = ((y0 + y) * SIDE + x0) * 3;
        rgb[to..to + w * 3].copy_from_slice(&scaled.rgb[y * w * 3..(y + 1) * w * 3]);
    }
    Image::new(SIDE, SIDE, rgb)
}

/// The file, cut out and fitted: what goes to the panel.
pub fn prepare(path: &Path, c: Option<Crop>) -> Result<Image, String> {
    let img = load(path)?;
    let img = match c {
        Some(c) => crop(&img, c)?,
        None => img,
    };
    Ok(fit(&img))
}

#[cfg(test)]
mod tests {
    use super::*;
    use shrimp_core::preview::{
        chunks, crc32, decode, encode, Cursor, Got, Header, Receiver, IMAGE_BYTES, STRIPS,
    };

    fn solid(w: usize, h: usize, c: [u8; 3]) -> Image {
        Image::new(w, h, c.repeat(w * h))
    }

    fn png_bytes(w: u32, h: u32, color: png::ColorType, data: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut enc = png::Encoder::new(&mut out, w, h);
        enc.set_color(color);
        enc.set_depth(png::BitDepth::Eight);
        enc.write_header().unwrap().write_image_data(data).unwrap();
        out
    }

    #[test]
    fn a_device_screen_goes_through_untouched() {
        let mut img = solid(480, 480, [10, 20, 30]);
        img.rgb[(7 * 480 + 400) * 3] = 250;
        assert_eq!(fit(&img), img);
    }

    #[test]
    fn a_wide_board_is_shrunk_and_letterboxed() {
        // 960 × 480, a checker of single pixels: averages to grey, rows 120…360 hold it.
        let mut img = solid(960, 480, [0, 0, 0]);
        for y in 0..480 {
            for x in 0..960 {
                if (x + y) % 2 == 0 {
                    img.rgb[(y * 960 + x) * 3..][..3].copy_from_slice(&[255, 255, 255]);
                }
            }
        }
        let f = fit(&img);
        assert_eq!((f.w, f.h), (480, 480));
        assert_eq!(f.px(240, 119), [0, 0, 0], "letterbox above");
        assert_eq!(f.px(240, 360), [0, 0, 0], "letterbox below");
        assert_eq!(f.px(0, 120), [128, 128, 128]);
        assert_eq!(f.px(479, 359), [128, 128, 128]);
    }

    #[test]
    fn a_small_image_is_grown_to_fit() {
        let img = solid(240, 120, [200, 100, 50]);
        let f = fit(&img);
        assert_eq!(f.px(0, 120), [200, 100, 50]);
        assert_eq!(f.px(479, 359), [200, 100, 50]);
        assert_eq!(f.px(0, 119), [0, 0, 0]);
    }

    #[test]
    fn crop_cuts_one_screen_out_of_a_board() {
        // A board of two screens side by side with a 20 px gap: the second one is cut out.
        let mut img = solid(980, 500, [255, 255, 255]);
        for y in 10..490 {
            for x in 490..970 {
                img.rgb[(y * 980 + x) * 3..][..3].copy_from_slice(&[0, 128, 255]);
            }
        }
        let c = Crop::parse("490,10,480,480").unwrap();
        let screen = crop(&img, c).unwrap();
        assert_eq!(fit(&screen), solid(480, 480, [0, 128, 255]));
        assert!(crop(&img, Crop::parse("600,10,480,480").unwrap()).is_err());
        assert!(Crop::parse("1,2,3").is_err());
        assert!(Crop::parse("1,2,0,4").is_err());
        assert!(Crop::parse("a,2,3,4").is_err());
    }

    #[test]
    fn png_colour_types_and_alpha_over_black() {
        let rgba = png_bytes(
            2,
            1,
            png::ColorType::Rgba,
            &[255, 0, 0, 255, 0, 0, 255, 128],
        );
        let img = load_png(&rgba).unwrap();
        assert_eq!(img.rgb, [255, 0, 0, 0, 0, 128]);
        let grey = png_bytes(2, 1, png::ColorType::Grayscale, &[0, 200]);
        assert_eq!(load_png(&grey).unwrap().rgb, [0, 0, 0, 200, 200, 200]);
        let ga = png_bytes(1, 1, png::ColorType::GrayscaleAlpha, &[200, 0]);
        assert_eq!(load_png(&ga).unwrap().rgb, [0, 0, 0]);
    }

    #[test]
    fn a_file_through_the_wire_to_the_panel() {
        // A PNG on disk, through every step the board takes: what the panel shows is the
        // fitted picture in RGB565.
        let dir = std::env::temp_dir().join(format!("shrimp-preview-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("board.png");
        let mut img = solid(600, 300, [30, 60, 90]);
        img.rgb[(150 * 600 + 300) * 3..][..3].copy_from_slice(&[255, 255, 255]);
        std::fs::write(&path, png_bytes(600, 300, png::ColorType::Rgb, &img.rgb)).unwrap();
        let fitted = prepare(&path, None).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        let stream = encode(&fitted.rgb);
        let mut rx = Receiver::new(Header {
            crc: crc32(&stream),
        });
        let (mut panel, mut cursor, mut strips) = (Vec::new(), Cursor::default(), 0);
        let mut last = false;
        for b in chunks(&stream, 1000).concat() {
            match rx.push(b) {
                Some(Got::Chunk { last: l, .. }) => {
                    let mut data = rx.payload();
                    while !data.is_empty() {
                        let (n, full) = cursor.take(data);
                        panel.extend_from_slice(&data[..n]);
                        data = &data[n..];
                        strips += full as usize;
                    }
                    last = l;
                }
                Some(Got::Fault(f)) => panic!("{f:?}"),
                None => {}
            }
        }
        assert!(last);
        assert_eq!(strips, STRIPS);
        assert_eq!(panel.len(), IMAGE_BYTES);
        let shown = decode(&panel);
        let at = |x: usize, y: usize| &shown[(y * 480 + x) * 3..][..3];
        assert_eq!(at(240, 50), [0, 0, 0], "letterbox");
        // 30, 60, 90 in RGB565 and back.
        assert_eq!(at(10, 240), [33, 60, 90]);
    }
}
