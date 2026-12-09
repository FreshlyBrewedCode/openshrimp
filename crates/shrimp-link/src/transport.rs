//! The established link: frames 3 and after. Each frame is one Noise transport message whose
//! plaintext is a kind byte ([`Kind`]) and the body.
//!
//! Noise's nonces count the messages in each direction, so a frame that is replayed, reordered,
//! dropped before a later one, truncated or changed does not verify. Any such failure closes the
//! link for good ([`Error::Closed`] afterwards): the transport is ordered and reliable
//! (WebSocket, later GATT with its own fragmentation), so a failure is never noise on the line.
//!
//! **No allocation per message** once the buffers have grown: [`Link::seal`] and [`Link::open`]
//! write into a `Vec` the caller keeps (cleared and reused), and sealing copies the body once
//! into a scratch buffer the link keeps, to put the kind byte in front of it.

use alloc::vec::Vec;

use snow::TransportState;

use crate::frame::Kind;
use crate::{Error, Result, MAX_BODY, TAG_LEN};

pub struct Link {
    transport: TransportState,
    scratch: Vec<u8>,
    failed: bool,
}

impl Link {
    pub(crate) fn new(transport: TransportState) -> Link {
        Link {
            transport,
            scratch: Vec::new(),
            failed: false,
        }
    }

    /// The bytes a frame of `body_len` takes on the wire.
    pub const fn sealed_len(body_len: usize) -> usize {
        1 + body_len + TAG_LEN
    }

    /// Encrypt one message into `out` (cleared first). Its capacity is kept between calls.
    pub fn seal(&mut self, kind: Kind, body: &[u8], out: &mut Vec<u8>) -> Result<()> {
        out.clear();
        out.resize(Self::sealed_len(body.len()), 0);
        let n = self.seal_into(kind, body, out)?;
        out.truncate(n);
        Ok(())
    }

    /// Encrypt one message into a buffer the caller owns; returns its length
    /// ([`sealed_len`](Self::sealed_len)).
    pub fn seal_into(&mut self, kind: Kind, body: &[u8], out: &mut [u8]) -> Result<usize> {
        if self.failed {
            return Err(Error::Closed);
        }
        if body.len() > MAX_BODY || out.len() < Self::sealed_len(body.len()) {
            return Err(Error::TooLarge);
        }
        self.scratch.clear();
        self.scratch.push(kind.byte());
        self.scratch.extend_from_slice(body);
        match self.transport.write_message(&self.scratch, out) {
            Ok(n) => Ok(n),
            Err(_) => {
                self.failed = true;
                Err(Error::Noise)
            }
        }
    }

    /// Decrypt one frame into `out` (cleared first): the kind, and the body in `out`.
    pub fn open(&mut self, frame: &[u8], out: &mut Vec<u8>) -> Result<Kind> {
        out.clear();
        out.resize(frame.len(), 0);
        let (kind, len) = match self.open_into(frame, out) {
            Ok((kind, body)) => (kind, body.len()),
            Err(e) => {
                out.clear();
                return Err(e);
            }
        };
        // The body sits after the kind byte: move it to the front.
        out.copy_within(1..1 + len, 0);
        out.truncate(len);
        Ok(kind)
    }

    /// Decrypt one frame into a buffer the caller owns (at least `frame.len()` bytes); returns
    /// the kind and the body, which borrows `out`.
    pub fn open_into<'a>(&mut self, frame: &[u8], out: &'a mut [u8]) -> Result<(Kind, &'a [u8])> {
        if self.failed {
            return Err(Error::Closed);
        }
        // A frame shorter than a tag and the kind byte was never one of ours.
        let result = if frame.len() < 1 + TAG_LEN {
            Err(Error::Truncated)
        } else if out.len() < frame.len() {
            Err(Error::TooLarge)
        } else {
            self.transport
                .read_message(frame, out)
                .map_err(|_| Error::Noise)
        };
        match result {
            Ok(n) if n >= 1 => Ok((Kind::from_byte(out[0]), &out[1..n])),
            Ok(_) => {
                self.failed = true;
                Err(Error::Truncated)
            }
            Err(e) => {
                self.failed = true;
                Err(e)
            }
        }
    }

    /// The link failed and is closed.
    pub fn is_closed(&self) -> bool {
        self.failed
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::handshake::{Accepted, DeviceHandshake, HubKeyPair};
    use alloc::vec;

    fn pair() -> (Link, Link) {
        let hub = HubKeyPair::generate().unwrap();
        let (dev, f1) = DeviceHandshake::connect(&hub.public).unwrap();
        let (f2, h) = Accepted::read(&hub.private, &f1)
            .unwrap()
            .respond(b"{}")
            .unwrap();
        let (_, d) = dev.finish(&f2).unwrap();
        (d.link, h.link)
    }

    #[test]
    fn text_and_binary_both_ways() {
        let (mut d, mut h) = pair();
        let mut ct = Vec::new();
        let mut pt = Vec::new();
        d.seal(Kind::Text, br#"{"t":"hello"}"#, &mut ct).unwrap();
        assert_eq!(ct.len(), Link::sealed_len(13));
        assert_eq!(h.open(&ct, &mut pt).unwrap(), Kind::Text);
        assert_eq!(pt, br#"{"t":"hello"}"#);
        h.seal(Kind::Binary, &[1, 2, 3], &mut ct).unwrap();
        assert_eq!(d.open(&ct, &mut pt).unwrap(), Kind::Binary);
        assert_eq!(pt, [1, 2, 3]);
        // An empty body and an unknown kind travel too.
        d.seal(Kind::Other(9), &[], &mut ct).unwrap();
        assert_eq!(h.open(&ct, &mut pt).unwrap(), Kind::Other(9));
        assert!(pt.is_empty());
    }

    #[test]
    fn the_largest_body_fits_and_one_more_does_not() {
        let (mut d, mut h) = pair();
        let body = vec![7u8; MAX_BODY];
        let mut ct = Vec::new();
        d.seal(Kind::Binary, &body, &mut ct).unwrap();
        assert_eq!(ct.len(), crate::MAX_NOISE_MESSAGE);
        let mut pt = Vec::new();
        assert_eq!(h.open(&ct, &mut pt).unwrap(), Kind::Binary);
        assert_eq!(pt.len(), MAX_BODY);
        let too_big = vec![0u8; MAX_BODY + 1];
        assert_eq!(
            d.seal(Kind::Binary, &too_big, &mut ct),
            Err(Error::TooLarge)
        );
    }

    #[test]
    fn a_replayed_frame_fails_and_closes_the_link() {
        let (mut d, mut h) = pair();
        let mut ct = Vec::new();
        let mut pt = Vec::new();
        d.seal(Kind::Text, b"yes", &mut ct).unwrap();
        h.open(&ct, &mut pt).unwrap();
        assert_eq!(h.open(&ct, &mut pt), Err(Error::Noise));
        assert!(h.is_closed());
        // Closed for good, even for a good next frame.
        d.seal(Kind::Text, b"next", &mut ct).unwrap();
        assert_eq!(h.open(&ct, &mut pt), Err(Error::Closed));
    }

    #[test]
    fn reordered_frames_fail() {
        let (mut d, mut h) = pair();
        let (mut a, mut b) = (Vec::new(), Vec::new());
        d.seal(Kind::Text, b"first", &mut a).unwrap();
        d.seal(Kind::Text, b"second", &mut b).unwrap();
        let mut pt = Vec::new();
        assert_eq!(h.open(&b, &mut pt), Err(Error::Noise));
    }

    #[test]
    fn a_dropped_frame_fails_the_next() {
        let (mut d, mut h) = pair();
        let mut ct = Vec::new();
        d.seal(Kind::Text, b"lost", &mut ct).unwrap();
        d.seal(Kind::Text, b"after", &mut ct).unwrap();
        let mut pt = Vec::new();
        assert_eq!(h.open(&ct, &mut pt), Err(Error::Noise));
    }

    #[test]
    fn truncated_and_changed_frames_fail() {
        for cut in [0usize, 1, 16, 17] {
            let (mut d, mut h) = pair();
            let mut ct = Vec::new();
            d.seal(Kind::Text, b"approve", &mut ct).unwrap();
            let mut pt = Vec::new();
            assert!(
                h.open(&ct[..cut.min(ct.len())], &mut pt).is_err(),
                "cut {cut}"
            );
            assert!(h.is_closed());
        }
        let (mut d, mut h) = pair();
        let mut ct = Vec::new();
        d.seal(Kind::Text, b"no", &mut ct).unwrap();
        ct[0] ^= 0x80;
        let mut pt = Vec::new();
        assert_eq!(h.open(&ct, &mut pt), Err(Error::Noise));
    }

    #[test]
    fn a_frame_from_another_session_fails() {
        let (mut d1, _) = pair();
        let (_, mut h2) = pair();
        let mut ct = Vec::new();
        d1.seal(Kind::Text, b"hi", &mut ct).unwrap();
        let mut pt = Vec::new();
        assert_eq!(h2.open(&ct, &mut pt), Err(Error::Noise));
    }

    #[test]
    fn buffers_are_reused() {
        let (mut d, mut h) = pair();
        let mut ct = Vec::with_capacity(4096 + 17);
        let mut pt = Vec::with_capacity(4096 + 17);
        let body = vec![0x5a; 4096];
        let (cc, pc) = (ct.capacity(), pt.capacity());
        for _ in 0..10 {
            d.seal(Kind::Text, &body, &mut ct).unwrap();
            h.open(&ct, &mut pt).unwrap();
        }
        assert_eq!((ct.capacity(), pt.capacity()), (cc, pc));
    }

    #[test]
    fn open_into_borrows_the_callers_buffer() {
        let (mut d, mut h) = pair();
        let mut frame = [0u8; 64];
        let n = d.seal_into(Kind::Text, b"{}", &mut frame).unwrap();
        let mut out = [0u8; 64];
        let (kind, body) = h.open_into(&frame[..n], &mut out).unwrap();
        assert_eq!((kind, body), (Kind::Text, &b"{}"[..]));
        let mut small = [0u8; 4];
        assert_eq!(
            d.seal_into(Kind::Text, b"{}", &mut small),
            Err(Error::TooLarge)
        );
    }
}
