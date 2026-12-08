//! The panel preview's wire format: a design tool that shows any image on the real panel,
//! sent from a host over the USB serial console (`crates/shrimp-firmware/preview.sh`). It is a
//! development tool over USB only; nothing here goes to or comes from the hub.
//!
//! **The image** is 480 × 480 RGB565, two bytes a pixel, big-endian (the panel's byte order:
//! what [`crate::raster`] keeps in its strip buffers). It travels in the order the board writes
//! the panel, so the board never holds more than a strip: [`STRIPS`] column strips
//! [`STRIP_W`] px wide, **right to left** (the panel scans along x from right to left); inside a
//! strip row by row from the top, each row left to right ([`offset`]). Each strip is then one
//! window push, exactly like a strip of a drawn scene.
//!
//! **The transfer:**
//!
//! 1. The host sends the console line `preview 480 480 <crc32>` ([`begin_line`]): the size and
//!    the CRC-32 of the whole image (8 hex digits). The board answers `PREVIEW|ready`.
//!    `preview off` ends a preview (the scene is drawn again).
//! 2. After that line the board reads the port as binary chunks, nothing else:
//!    `"SP"`, the chunk number (u16 LE, from 0), the payload length (u16 LE, 1…[`CHUNK_MAX`]),
//!    the payload, the CRC-32 of number, length and payload (u32 LE) ([`chunk`]).
//! 3. The board answers every chunk with `PREVIEW|ack|<n>` once its bytes are on their way to
//!    the panel; the host keeps at most [`WINDOW`] chunks unanswered, so the board's receive
//!    buffer cannot overrun. After the last chunk (the image's bytes complete, its CRC right)
//!    it says `PREVIEW|done`.
//! 4. Anything wrong (no magic, a wrong number or length, a bad CRC, the whole image's CRC, no
//!    byte for [`TIMEOUT_MS`]) ends the transfer: `PREVIEW|error|<why>`, the board drops what
//!    is still in flight and draws the scene again.
//!
//! The ESP-IDF log shares the port only in the other direction (board to host), so it cannot be
//! read as image data; the host picks the board's answers out of the log by their `PREVIEW|`
//! prefix ([`Reply::parse`]).

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

/// The panel's side in pixels.
pub const SIDE: usize = 480;
/// The width of a column strip on the wire.
pub const STRIP_W: usize = 48;
/// Strips in an image (right to left).
pub const STRIPS: usize = SIDE / STRIP_W;
/// Bytes in a strip and in the whole image.
pub const STRIP_BYTES: usize = STRIP_W * SIDE * 2;
pub const IMAGE_BYTES: usize = SIDE * SIDE * 2;
/// The largest payload of a chunk.
pub const CHUNK_MAX: usize = 1024;
/// A chunk's framing around its payload: magic, number, length, CRC.
pub const CHUNK_OVERHEAD: usize = 2 + 2 + 2 + 4;
/// Chunks the host may send before the board has answered them.
pub const WINDOW: usize = 4;
/// The board gives a transfer up when no byte came for this long.
pub const TIMEOUT_MS: u32 = 3000;
/// A chunk starts with these two bytes.
pub const MAGIC: [u8; 2] = *b"SP";

/// The strip `i` (0 is the rightmost) as (x, y, w, h) in panel pixels.
pub const fn strip_area(i: usize) -> (usize, usize, usize, usize) {
    (SIDE - (i + 1) * STRIP_W, 0, STRIP_W, SIDE)
}

/// Where pixel (x, y) of the image starts in the stream (bytes).
pub const fn offset(x: usize, y: usize) -> usize {
    let strip = (SIDE - 1 - x) / STRIP_W;
    let x0 = SIDE - (strip + 1) * STRIP_W;
    strip * STRIP_BYTES + (y * STRIP_W + (x - x0)) * 2
}

/// The image (`rgb`: 480 × 480 × 3 bytes, row-major) as the stream the board writes.
pub fn encode(rgb: &[u8]) -> Vec<u8> {
    assert_eq!(rgb.len(), SIDE * SIDE * 3, "encode: not 480 × 480 RGB");
    let mut out = alloc::vec![0u8; IMAGE_BYTES];
    for y in 0..SIDE {
        for x in 0..SIDE {
            let p = &rgb[(y * SIDE + x) * 3..][..3];
            let at = offset(x, y);
            out[at..at + 2].copy_from_slice(&rgb565(p[0], p[1], p[2]).to_be_bytes());
        }
    }
    out
}

/// The stream back to a 480 × 480 RGB image (each channel widened to 8 bits as the panel
/// shows it).
pub fn decode(stream: &[u8]) -> Vec<u8> {
    assert_eq!(stream.len(), IMAGE_BYTES, "decode: not a whole image");
    let mut rgb = alloc::vec![0u8; SIDE * SIDE * 3];
    for y in 0..SIDE {
        for x in 0..SIDE {
            let at = offset(x, y);
            let v = u16::from_be_bytes([stream[at], stream[at + 1]]) as u32;
            let (r, g, b) = ((v >> 11) & 31, (v >> 5) & 63, v & 31);
            let p = &mut rgb[(y * SIDE + x) * 3..][..3];
            p[0] = (r << 3 | r >> 2) as u8;
            p[1] = (g << 2 | g >> 4) as u8;
            p[2] = (b << 3 | b >> 2) as u8;
        }
    }
    rgb
}

/// RGB565 as a plain value, rounded as the rasterizer rounds (`raster::rgb565`).
pub const fn rgb565(r: u8, g: u8, b: u8) -> u16 {
    let r = (r as u32 * 31 + 127) / 255;
    let g = (g as u32 * 63 + 127) / 255;
    let b = (b as u32 * 31 + 127) / 255;
    ((r << 11) | (g << 5) | b) as u16
}

const CRC_TABLE: [u32; 256] = {
    let mut t = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 != 0 {
                0xEDB8_8320 ^ (c >> 1)
            } else {
                c >> 1
            };
            k += 1;
        }
        t[i] = c;
        i += 1;
    }
    t
};

/// CRC-32 (IEEE, as zlib and `binascii.crc32`), fed in pieces.
#[derive(Clone, Copy, Debug)]
pub struct Crc32(u32);

impl Default for Crc32 {
    fn default() -> Self {
        Crc32(0xFFFF_FFFF)
    }
}

impl Crc32 {
    pub fn update(&mut self, data: &[u8]) {
        let mut c = self.0;
        for &b in data {
            c = CRC_TABLE[((c ^ b as u32) & 0xFF) as usize] ^ (c >> 8);
        }
        self.0 = c;
    }

    pub fn finish(self) -> u32 {
        !self.0
    }
}

pub fn crc32(data: &[u8]) -> u32 {
    let mut c = Crc32::default();
    c.update(data);
    c.finish()
}

/// What a transfer announces.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Header {
    /// The CRC-32 of the whole stream.
    pub crc: u32,
}

/// A `preview …` console line.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Command {
    Begin(Header),
    Off,
}

/// The console line that starts a transfer of `stream` (with its newline).
pub fn begin_line(stream: &[u8]) -> String {
    format!("preview {SIDE} {SIDE} {:08x}\n", crc32(stream))
}

/// The words after `preview` on a console line: `480 480 <crc32 hex>` or `off`. Another size
/// is refused (the board shows full-screen images only).
pub fn parse_command(args: &[&str]) -> Option<Command> {
    match args {
        ["off"] => Some(Command::Off),
        [w, h, crc] => {
            let side = format!("{SIDE}");
            if *w != side || *h != side || crc.len() != 8 {
                return None;
            }
            let crc = u32::from_str_radix(crc, 16).ok()?;
            Some(Command::Begin(Header { crc }))
        }
        _ => None,
    }
}

/// One chunk on the wire: magic, number, length, payload, CRC (appended to `out`).
pub fn chunk(seq: u16, payload: &[u8], out: &mut Vec<u8>) {
    assert!(
        !payload.is_empty() && payload.len() <= CHUNK_MAX,
        "chunk: payload of 1…{CHUNK_MAX} bytes"
    );
    let head = {
        let mut h = [0u8; 4];
        h[..2].copy_from_slice(&seq.to_le_bytes());
        h[2..].copy_from_slice(&(payload.len() as u16).to_le_bytes());
        h
    };
    let mut c = Crc32::default();
    c.update(&head);
    c.update(payload);
    out.extend_from_slice(&MAGIC);
    out.extend_from_slice(&head);
    out.extend_from_slice(payload);
    out.extend_from_slice(&c.finish().to_le_bytes());
}

/// The stream cut into chunks of `size` bytes (the last one shorter), each framed.
pub fn chunks(stream: &[u8], size: usize) -> Vec<Vec<u8>> {
    stream
        .chunks(size.clamp(1, CHUNK_MAX))
        .enumerate()
        .map(|(i, p)| {
            let mut out = Vec::with_capacity(p.len() + CHUNK_OVERHEAD);
            chunk(i as u16, p, &mut out);
            out
        })
        .collect()
}

/// Why a transfer ended badly.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fault {
    /// A chunk did not start with [`MAGIC`].
    Magic,
    /// A chunk's number is not the next one.
    Sequence,
    /// A chunk's length is 0, over [`CHUNK_MAX`] or past the image's end.
    Length,
    /// A chunk's CRC does not match.
    Chunk,
    /// The whole image's CRC does not match the announced one.
    Image,
    /// No byte for [`TIMEOUT_MS`].
    Timeout,
}

impl Fault {
    pub fn name(self) -> &'static str {
        match self {
            Fault::Magic => "magic",
            Fault::Sequence => "sequence",
            Fault::Length => "length",
            Fault::Chunk => "chunk-crc",
            Fault::Image => "image-crc",
            Fault::Timeout => "timeout",
        }
    }
}

/// What a byte completed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Got {
    /// Chunk `seq` is whole and right: its bytes are [`Receiver::payload`]. `last`: the image
    /// is complete (and its CRC right).
    Chunk { seq: u16, last: bool },
    /// The transfer is over, badly; the receiver takes nothing more.
    Fault(Fault),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum State {
    /// Waiting for the magic's byte `.0`.
    Magic(usize),
    /// Number and length, `.0` bytes of 4 read.
    Head(usize),
    /// Payload bytes read so far.
    Payload(usize),
    /// CRC bytes read so far.
    Crc(usize),
    Over,
}

/// The board's side of a transfer: fed the port's bytes one by one after the `preview` line.
/// Holds one chunk's payload, never more.
pub struct Receiver {
    header: Header,
    state: State,
    head: [u8; 4],
    len: usize,
    crc: [u8; 4],
    payload: Vec<u8>,
    /// The next chunk number.
    seq: u16,
    /// Image bytes received (in whole, checked chunks).
    got: usize,
    image: Crc32,
}

impl Receiver {
    pub fn new(header: Header) -> Self {
        Receiver {
            header,
            state: State::Magic(0),
            head: [0; 4],
            len: 0,
            crc: [0; 4],
            payload: Vec::with_capacity(CHUNK_MAX),
            seq: 0,
            got: 0,
            image: Crc32::default(),
        }
    }

    /// The payload of the chunk [`Got::Chunk`] just reported.
    pub fn payload(&self) -> &[u8] {
        &self.payload
    }

    /// Image bytes received so far.
    pub fn received(&self) -> usize {
        self.got
    }

    /// Whether the transfer is over (complete or failed).
    pub fn over(&self) -> bool {
        self.state == State::Over
    }

    fn fail(&mut self, f: Fault) -> Option<Got> {
        self.state = State::Over;
        Some(Got::Fault(f))
    }

    /// One byte from the port. Before the first chunk a CR or LF is skipped (the end of the
    /// `preview` line); anything else that is not a chunk ends the transfer.
    pub fn push(&mut self, b: u8) -> Option<Got> {
        match self.state {
            State::Over => None,
            State::Magic(0) if self.seq == 0 && (b == b'\r' || b == b'\n') => None,
            State::Magic(i) => {
                if b != MAGIC[i] {
                    return self.fail(Fault::Magic);
                }
                self.state = if i + 1 == MAGIC.len() {
                    State::Head(0)
                } else {
                    State::Magic(i + 1)
                };
                None
            }
            State::Head(i) => {
                self.head[i] = b;
                if i + 1 < 4 {
                    self.state = State::Head(i + 1);
                    return None;
                }
                let seq = u16::from_le_bytes([self.head[0], self.head[1]]);
                let len = u16::from_le_bytes([self.head[2], self.head[3]]) as usize;
                if seq != self.seq {
                    return self.fail(Fault::Sequence);
                }
                if len == 0 || len > CHUNK_MAX || self.got + len > IMAGE_BYTES {
                    return self.fail(Fault::Length);
                }
                self.len = len;
                self.payload.clear();
                self.state = State::Payload(0);
                None
            }
            State::Payload(i) => {
                self.payload.push(b);
                self.state = if i + 1 == self.len {
                    State::Crc(0)
                } else {
                    State::Payload(i + 1)
                };
                None
            }
            State::Crc(i) => {
                self.crc[i] = b;
                if i + 1 < 4 {
                    self.state = State::Crc(i + 1);
                    return None;
                }
                let mut c = Crc32::default();
                c.update(&self.head);
                c.update(&self.payload);
                if c.finish() != u32::from_le_bytes(self.crc) {
                    return self.fail(Fault::Chunk);
                }
                self.image.update(&self.payload);
                self.got += self.len;
                let seq = self.seq;
                self.seq = self.seq.wrapping_add(1);
                let last = self.got == IMAGE_BYTES;
                if last {
                    self.state = State::Over;
                    if self.image.finish() != self.header.crc {
                        return Some(Got::Fault(Fault::Image));
                    }
                } else {
                    self.state = State::Magic(0);
                }
                Some(Got::Chunk { seq, last })
            }
        }
    }
}

/// Where the next stream byte lands on the board: which strip, how far into it. Fed the
/// payloads in order; says when a strip is full (then it goes to the panel).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Cursor {
    /// The strip being filled (0 is the rightmost; [`STRIPS`] when the image is complete).
    pub strip: usize,
    /// Bytes of it filled.
    pub at: usize,
}

impl Cursor {
    /// Takes up to the rest of the current strip from `data`: returns how many bytes go into
    /// the strip at [`Cursor::at`] (before the call) and whether the strip is full after them.
    pub fn take(&mut self, data: &[u8]) -> (usize, bool) {
        if self.strip >= STRIPS {
            return (0, false);
        }
        let n = data.len().min(STRIP_BYTES - self.at);
        self.at += n;
        if self.at == STRIP_BYTES {
            self.strip += 1;
            self.at = 0;
            return (n, true);
        }
        (n, false)
    }
}

/// What the board says on the console about a preview, one line each, `PREVIEW|` first.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Reply {
    /// The `preview` line is taken: send the chunks.
    Ready,
    /// Chunk `n` is on its way to the panel.
    Ack(u16),
    /// The whole image is on the panel.
    Done,
    /// The transfer failed (a [`Fault`]'s name, or `busy`); the scene is drawn again.
    Error(String),
    /// The preview ended (a button, `off`, a widget that wants attention, a new transfer
    /// failing); the scene is drawn again.
    End(String),
}

impl Reply {
    pub fn line(&self) -> String {
        match self {
            Reply::Ready => "PREVIEW|ready".into(),
            Reply::Ack(n) => format!("PREVIEW|ack|{n}"),
            Reply::Done => "PREVIEW|done".into(),
            Reply::Error(why) => format!("PREVIEW|error|{why}"),
            Reply::End(why) => format!("PREVIEW|end|{why}"),
        }
    }

    /// The reply in a line of the board's console output (which also carries the log, with
    /// its prefixes and colour codes); None if the line has none.
    pub fn parse(line: &str) -> Option<Reply> {
        let at = line.find("PREVIEW|")?;
        // Up to the log's colour code or the line's end.
        let rest = line[at + "PREVIEW|".len()..]
            .split(['\x1b', '\r', '\n'])
            .next()
            .unwrap_or("")
            .trim_end();
        let mut parts = rest.split('|');
        let word = |s: Option<&str>| String::from(s.unwrap_or(""));
        Some(match parts.next()? {
            "ready" => Reply::Ready,
            "done" => Reply::Done,
            "ack" => Reply::Ack(parts.next()?.parse().ok()?),
            "error" => Reply::Error(word(parts.next())),
            "end" => Reply::End(word(parts.next())),
            _ => return None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;

    /// A test picture: a gradient with a white square, so place and colour both show.
    fn picture() -> Vec<u8> {
        let mut rgb = vec![0u8; SIDE * SIDE * 3];
        for y in 0..SIDE {
            for x in 0..SIDE {
                let p = &mut rgb[(y * SIDE + x) * 3..][..3];
                p[0] = (x * 255 / (SIDE - 1)) as u8;
                p[1] = (y * 255 / (SIDE - 1)) as u8;
                p[2] = ((x + y) % 256) as u8;
                if (100..140).contains(&x) && (300..340).contains(&y) {
                    p.copy_from_slice(&[255, 255, 255]);
                }
            }
        }
        rgb
    }

    /// What the panel shows of `rgb`: each pixel through RGB565 and widened again.
    fn quantized(rgb: &[u8]) -> Vec<u8> {
        let widen = |v: u32, bits: u32| ((v << (8 - bits)) | (v >> (2 * bits - 8))) as u8;
        rgb.chunks(3)
            .flat_map(|p| {
                let v = rgb565(p[0], p[1], p[2]) as u32;
                [widen(v >> 11, 5), widen((v >> 5) & 63, 6), widen(v & 31, 5)]
            })
            .collect()
    }

    #[test]
    fn the_stream_is_strips_right_to_left_rows_inside() {
        assert_eq!(STRIPS, 10);
        assert_eq!(strip_area(0), (432, 0, 48, 480));
        assert_eq!(strip_area(9), (0, 0, 48, 480));
        // The top-left pixel of the rightmost strip comes first, its next row 48 px later.
        assert_eq!(offset(432, 0), 0);
        assert_eq!(offset(433, 0), 2);
        assert_eq!(offset(479, 0), 94);
        assert_eq!(offset(432, 1), 96);
        assert_eq!(offset(479, 479), STRIP_BYTES - 2);
        assert_eq!(offset(384, 0), STRIP_BYTES);
        assert_eq!(offset(431, 0), STRIP_BYTES + 94);
        assert_eq!(offset(0, 479), IMAGE_BYTES - 96);
        // Every pixel has its own two bytes.
        let mut seen = vec![false; IMAGE_BYTES / 2];
        for y in 0..SIDE {
            for x in 0..SIDE {
                let i = offset(x, y) / 2;
                assert!(!seen[i]);
                seen[i] = true;
            }
        }
    }

    #[test]
    fn rgb565_rounds_as_the_rasterizer_and_goes_big_endian() {
        assert_eq!(rgb565(255, 255, 255), 0xFFFF);
        assert_eq!(rgb565(255, 0, 0), 0xF800);
        assert_eq!(rgb565(0, 255, 0), 0x07E0);
        assert_eq!(rgb565(0, 0, 255), 0x001F);
        let px = [255u8, 0, 0];
        let s = encode(&{
            let mut rgb = vec![0u8; SIDE * SIDE * 3];
            rgb[(SIDE - 48) * 3..][..3].copy_from_slice(&px);
            rgb
        });
        assert_eq!(&s[..2], &[0xF8, 0x00], "high byte first");
    }

    #[test]
    fn encode_then_decode_gives_the_picture_back() {
        let rgb = picture();
        let stream = encode(&rgb);
        assert_eq!(stream.len(), IMAGE_BYTES);
        assert_eq!(decode(&stream), quantized(&rgb));
    }

    #[test]
    fn crc32_is_the_usual_one() {
        assert_eq!(crc32(b""), 0);
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        let mut c = Crc32::default();
        c.update(b"1234");
        c.update(b"56789");
        assert_eq!(c.finish(), 0xCBF4_3926);
    }

    #[test]
    fn the_preview_line() {
        let stream = encode(&picture());
        let line = begin_line(&stream);
        assert!(line.starts_with("preview 480 480 ") && line.ends_with('\n'));
        let words: Vec<&str> = line.split_whitespace().skip(1).collect();
        assert_eq!(
            parse_command(&words),
            Some(Command::Begin(Header {
                crc: crc32(&stream)
            }))
        );
        assert_eq!(parse_command(&["off"]), Some(Command::Off));
        assert_eq!(parse_command(&["240", "240", "00000000"]), None);
        assert_eq!(parse_command(&["480", "480", "xyz"]), None);
        assert_eq!(parse_command(&[]), None);
        assert!(line.len() < 64, "fits the console's line buffer");
    }

    /// Feeds `bytes` and collects the image the board would write, strip by strip.
    fn receive(header: Header, bytes: &[u8]) -> (Vec<u8>, Vec<Got>, usize) {
        let mut rx = Receiver::new(header);
        let mut image = Vec::new();
        let mut events = Vec::new();
        let mut cursor = Cursor::default();
        let mut strips = 0;
        for &b in bytes {
            if let Some(g) = rx.push(b) {
                if let Got::Chunk { .. } = g {
                    let mut data = rx.payload();
                    while !data.is_empty() {
                        let (n, full) = cursor.take(data);
                        image.extend_from_slice(&data[..n]);
                        data = &data[n..];
                        strips += full as usize;
                    }
                }
                events.push(g);
            }
        }
        (image, events, strips)
    }

    #[test]
    fn chunks_round_trip_into_whole_strips() {
        let stream = encode(&picture());
        let header = Header {
            crc: crc32(&stream),
        };
        for size in [1000, 1024, 960, 777] {
            let mut wire = b"\n".to_vec();
            for c in chunks(&stream, size) {
                wire.extend_from_slice(&c);
            }
            let (image, events, strips) = receive(header, &wire);
            assert_eq!(image, stream, "size {size}");
            assert_eq!(strips, STRIPS);
            let n = stream.len().div_ceil(size);
            assert_eq!(events.len(), n);
            assert_eq!(
                events[n - 1],
                Got::Chunk {
                    seq: (n - 1) as u16,
                    last: true
                }
            );
            assert!(events[..n - 1]
                .iter()
                .all(|g| matches!(g, Got::Chunk { last: false, .. })));
        }
    }

    #[test]
    fn a_corrupted_chunk_is_caught() {
        let stream = encode(&picture());
        let header = Header {
            crc: crc32(&stream),
        };
        let all = chunks(&stream, 1000);
        let wire = |f: &dyn Fn(&mut Vec<Vec<u8>>)| {
            let mut c = all.clone();
            f(&mut c);
            c.concat()
        };
        let fault = |w: &[u8]| receive(header, w).1.last().copied();
        // A flipped bit in a payload, in the CRC, in the length.
        assert_eq!(
            fault(&wire(&|c| c[3][100] ^= 0x10)),
            Some(Got::Fault(Fault::Chunk))
        );
        assert_eq!(
            fault(&wire(&|c| {
                let n = c[5].len();
                c[5][n - 1] ^= 1
            })),
            Some(Got::Fault(Fault::Chunk))
        );
        assert_eq!(
            fault(&wire(&|c| c[2][4] = 0xFF)),
            Some(Got::Fault(Fault::Chunk)),
            "a shorter length reads the wrong bytes as the CRC"
        );
        assert_eq!(
            fault(&wire(&|c| c[2][5] = 0x08)),
            Some(Got::Fault(Fault::Length))
        );
        // A lost chunk, one sent twice, a lost byte, text in the stream.
        assert_eq!(
            fault(&wire(&|c| {
                c.remove(7);
            })),
            Some(Got::Fault(Fault::Sequence))
        );
        assert_eq!(
            fault(&wire(&|c| {
                let d = c[7].clone();
                c.insert(7, d)
            })),
            Some(Got::Fault(Fault::Sequence))
        );
        assert_eq!(
            fault(&wire(&|c| {
                c[4].remove(50);
            })),
            Some(Got::Fault(Fault::Chunk)),
            "the payload runs into the next chunk"
        );
        assert_eq!(
            fault(b"I (1234) shrimp: hello\n"),
            Some(Got::Fault(Fault::Magic))
        );
        // The wrong image: every chunk right, the whole CRC not.
        let wrong = Header { crc: 0x1234_5678 };
        assert_eq!(
            receive(wrong, &all.concat()).1.last().copied(),
            Some(Got::Fault(Fault::Image))
        );
        // Nothing more is taken after a fault.
        let mut rx = Receiver::new(header);
        assert_eq!(rx.push(b'X'), Some(Got::Fault(Fault::Magic)));
        assert!(rx.over());
        assert_eq!(rx.push(b'S'), None);
    }

    #[test]
    fn replies_are_found_in_the_log() {
        for r in [
            Reply::Ready,
            Reply::Ack(479),
            Reply::Done,
            Reply::Error("chunk-crc".into()),
            Reply::End("button".into()),
        ] {
            assert_eq!(Reply::parse(&r.line()), Some(r.clone()));
            let logged = format!("\x1b[0;32mI (51234) shrimp_firmware: {}\x1b[0m\r", r.line());
            assert_eq!(Reply::parse(&logged), Some(r));
        }
        assert_eq!(Reply::parse("I (1) wifi: up"), None);
        assert_eq!(Reply::parse("PREVIEW|ack|x"), None);
    }
}
