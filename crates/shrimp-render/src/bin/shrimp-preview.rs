//! `shrimp-preview <image> [--crop x,y,w,h] [--port PORT] [--out FILE.png] [--log]`: shows a
//! PNG or JPEG full screen on the board's panel, sent over the USB serial console. The
//! image is cut out (`--crop`, in the file's pixels), scaled to fit 480 × 480, letterboxed in
//! black and streamed in the panel's own order (`shrimp_core::preview`). `--out` writes the
//! picture as the panel will show it (RGB565) to a PNG, with or without a port.
//! `shrimp-preview off --port PORT` ends a preview; so does any button on the board.
//!
//! Opening the port does not reset the board (as `serial.py`). `--log` prints the board's log
//! lines meanwhile (they may hold addresses: don't paste them into the repo).

use shrimp_core::preview::{self, Reply, CHUNK_MAX, WINDOW};
use shrimp_render::preview::{prepare, Crop};
use shrimp_render::write_png;
use std::path::PathBuf;
use std::time::{Duration, Instant};

const USAGE: &str = "shrimp-preview <image> [--crop x,y,w,h] [--port PORT] [--out FILE.png] [--log]
shrimp-preview off --port PORT";

/// How long to wait for the board's answer to the `preview` line, and to a chunk.
const READY_WAIT: Duration = Duration::from_secs(3);
const ACK_WAIT: Duration = Duration::from_secs(3);

fn main() {
    if let Err(e) = run() {
        eprintln!("shrimp-preview: {e}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let mut args = std::env::args().skip(1);
    let (mut image, mut crop, mut port, mut out, mut log) = (None, None, None, None, false);
    while let Some(a) = args.next() {
        let mut value = |what: &str| args.next().ok_or(format!("{what} needs a value"));
        match a.as_str() {
            "--crop" => crop = Some(Crop::parse(&value("--crop")?)?),
            "--port" => port = Some(value("--port")?),
            "--out" => out = Some(PathBuf::from(value("--out")?)),
            "--log" => log = true,
            "-h" | "--help" => {
                println!("{USAGE}");
                return Ok(());
            }
            _ if image.is_none() && !a.starts_with("--") => image = Some(a),
            _ => return Err(format!("{a}: not understood\n{USAGE}")),
        }
    }
    let image = image.ok_or(USAGE)?;
    if image == "off" {
        let port = port.ok_or("off needs --port")?;
        let mut s = serial::Port::open(&port)?;
        s.write_all(b"preview off\n")?;
        let t = Instant::now();
        while t.elapsed() < READY_WAIT {
            if let Some(Reply::End(why)) = s.reply(Duration::from_millis(200), log)? {
                println!("preview ended ({why})");
                return Ok(());
            }
        }
        return Err("no answer from the board (is the preview firmware on it?)".into());
    }
    if port.is_none() && out.is_none() {
        return Err(format!("--port, --out or both\n{USAGE}"));
    }
    let picture = prepare(&PathBuf::from(&image), crop)?;
    let stream = preview::encode(&picture.rgb);
    if let Some(out) = &out {
        let shown = preview::decode(&stream);
        write_png(out, &shown, preview::SIDE as u32, preview::SIDE as u32);
        println!("{}: as the panel shows it", out.display());
    }
    let Some(port) = port else { return Ok(()) };
    send(&port, &stream, log)
}

/// The transfer: the `preview` line, then the chunks, at most [`WINDOW`] unanswered.
fn send(port: &str, stream: &[u8], log: bool) -> Result<(), String> {
    let mut s = serial::Port::open(port)?;
    let chunks = preview::chunks(stream, CHUNK_MAX);
    let t0 = Instant::now();
    s.write_all(preview::begin_line(stream).as_bytes())?;
    loop {
        match s.reply(READY_WAIT, log)? {
            Some(Reply::Ready) => break,
            Some(Reply::Error(why)) => return Err(format!("the board refused: {why}")),
            Some(_) => continue,
            None => {
                return Err(
                    "no answer to the preview line (is the preview firmware on the board?)".into(),
                )
            }
        }
    }
    let (mut next, mut acked) = (0usize, 0usize);
    while acked < chunks.len() {
        while next < chunks.len() && next - acked < WINDOW {
            s.write_all(&chunks[next])?;
            next += 1;
        }
        match s.reply(ACK_WAIT, log)? {
            Some(Reply::Ack(n)) if n as usize == acked => acked += 1,
            Some(Reply::Ack(n)) => return Err(format!("ack {n} out of order (want {acked})")),
            Some(Reply::Error(why)) => return Err(format!("the board gave up: {why}")),
            Some(Reply::End(why)) => return Err(format!("the preview ended on the board: {why}")),
            Some(_) => {}
            None => return Err(format!("no ack for chunk {acked} (gave up)")),
        }
        if acked % 48 == 0 || acked == chunks.len() {
            eprint!(
                "\r{} of {} KB",
                acked * CHUNK_MAX / 1024,
                stream.len() / 1024
            );
        }
    }
    eprintln!();
    loop {
        match s.reply(ACK_WAIT, log)? {
            Some(Reply::Done) => break,
            Some(Reply::Error(why)) => return Err(format!("the board gave up: {why}")),
            Some(_) => {}
            None => return Err("all chunks acknowledged, but no done".into()),
        }
    }
    let secs = t0.elapsed().as_secs_f64();
    println!(
        "on the panel in {secs:.2} s ({:.0} KB/s); any button or `shrimp-preview off` ends it",
        stream.len() as f64 / 1024.0 / secs
    );
    Ok(())
}

/// The serial port in raw mode (Linux), as `serial.py` opens it: no reset on open or close.
mod serial {
    use shrimp_core::preview::Reply;
    use std::ffi::CString;
    use std::time::{Duration, Instant};

    pub struct Port {
        fd: i32,
        line: Vec<u8>,
    }

    impl Drop for Port {
        fn drop(&mut self) {
            unsafe { libc::close(self.fd) };
        }
    }

    fn err(what: &str) -> String {
        format!("{what}: {}", std::io::Error::last_os_error())
    }

    impl Port {
        pub fn open(path: &str) -> Result<Port, String> {
            let c = CString::new(path).map_err(|_| "bad port path")?;
            let fd =
                unsafe { libc::open(c.as_ptr(), libc::O_RDWR | libc::O_NOCTTY | libc::O_NONBLOCK) };
            if fd < 0 {
                return Err(err(path));
            }
            let port = Port {
                fd,
                line: Vec::new(),
            };
            unsafe {
                let mut t: libc::termios = std::mem::zeroed();
                if libc::tcgetattr(fd, &mut t) != 0 {
                    return Err(err("tcgetattr"));
                }
                libc::cfmakeraw(&mut t);
                // No HUPCL: closing the port does not reset the board.
                t.c_cflag = libc::CS8 | libc::CREAD | libc::CLOCAL;
                libc::cfsetispeed(&mut t, libc::B115200);
                libc::cfsetospeed(&mut t, libc::B115200);
                if libc::tcsetattr(fd, libc::TCSANOW, &t) != 0 {
                    return Err(err("tcsetattr"));
                }
                // What the board printed before we came: not ours.
                libc::tcflush(fd, libc::TCIFLUSH);
            }
            Ok(port)
        }

        fn wait(&self, events: i16, ms: i32) -> Result<bool, String> {
            let mut p = libc::pollfd {
                fd: self.fd,
                events,
                revents: 0,
            };
            let n = unsafe { libc::poll(&mut p, 1, ms) };
            if n < 0 {
                return Err(err("poll"));
            }
            Ok(n > 0)
        }

        pub fn write_all(&mut self, mut data: &[u8]) -> Result<(), String> {
            while !data.is_empty() {
                if !self.wait(libc::POLLOUT, 3000)? {
                    return Err("the port takes no more bytes (board gone?)".into());
                }
                let n = unsafe { libc::write(self.fd, data.as_ptr().cast(), data.len()) };
                if n < 0 {
                    let e = std::io::Error::last_os_error();
                    if e.kind() == std::io::ErrorKind::WouldBlock {
                        continue;
                    }
                    return Err(format!("write: {e}"));
                }
                data = &data[n as usize..];
            }
            Ok(())
        }

        /// The next `PREVIEW|` line from the board within `within`; None if none came. Other
        /// lines (the log) are printed with `log`, else dropped.
        pub fn reply(&mut self, within: Duration, log: bool) -> Result<Option<Reply>, String> {
            let end = Instant::now() + within;
            loop {
                while let Some(i) = self.line.iter().position(|&b| b == b'\n') {
                    let line: Vec<u8> = self.line.drain(..=i).collect();
                    let text = String::from_utf8_lossy(&line);
                    if let Some(r) = Reply::parse(&text) {
                        return Ok(Some(r));
                    }
                    if log {
                        eprint!("{text}");
                    }
                }
                let left = end.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    return Ok(None);
                }
                if !self.wait(libc::POLLIN, left.as_millis().max(1) as i32)? {
                    continue;
                }
                let mut buf = [0u8; 4096];
                let n = unsafe { libc::read(self.fd, buf.as_mut_ptr().cast(), buf.len()) };
                if n < 0 {
                    let e = std::io::Error::last_os_error();
                    if e.kind() == std::io::ErrorKind::WouldBlock {
                        continue;
                    }
                    return Err(format!("read: {e}"));
                }
                if n == 0 {
                    return Err("the port closed (board gone?)".into());
                }
                self.line.extend_from_slice(&buf[..n as usize]);
            }
        }
    }
}
