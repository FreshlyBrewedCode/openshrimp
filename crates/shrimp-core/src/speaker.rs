//! Spoken replies on the device link (an experiment, the S3 only): the hub's binary frames of
//! speech, and the bounded buffer between the link and the speaker. The codec, I2S and the task
//! that plays are the firmware's (`audio/speaker.rs`); everything here is plain, host-tested.
//!
//! - **The frame** ([`parse`]): byte 0 is the kind, `0x03`; bytes 1 to 4 a sequence number (u32,
//!   little-endian, 0 for an utterance's first chunk); then 20 ms of audio, 640 bytes of mono
//!   `pcm16` at 16 kHz. A bare header ends the utterance (what is buffered still plays), or,
//!   numbered [`STOP_SEQ`], stops it at once. Chunk 0 starts a new utterance over the old one.
//! - **Cancelled** ([`Speech::cancel`]): the rest of that utterance is ignored until a chunk 0.
//! - **The buffer** ([`Speech`]): at most [`CAPACITY`] chunks, all allocated once. It plays once
//!   [`PREBUFFER`] chunks are in (or the first has waited [`PREBUFFER_WAIT_MS`], or the end is
//!   known). Run dry before the end (the hub thinks between two phrases, or the network
//!   stalls), it says silence and fills up again the same way; after [`IDLE_MS`] of that the
//!   speaker may close, and the next chunk opens it again.

use alloc::vec::Vec;

use crate::audio::{BLOCK_SAMPLES, HEADER_BYTES};

/// The frame kind of a chunk of speech (byte 0 of a binary frame).
pub const SPEAKER_FRAME: u8 = 0x03;
/// A bare header with this number stops the speech at once.
pub const STOP_SEQ: u32 = u32::MAX;
/// The audio of one chunk: 20 ms of mono `pcm16` at 16 kHz.
pub const CHUNK_BYTES: usize = 2 * BLOCK_SAMPLES;
/// A chunk as a frame, header included.
pub const FRAME_BYTES: usize = HEADER_BYTES + CHUNK_BYTES;
/// Chunks kept at most: 5.12 s (160 KB, for PSRAM). More than that is dropped.
pub const CAPACITY: usize = 256;
/// Chunks in the buffer before it plays: 200 ms.
pub const PREBUFFER: usize = 10;
/// …or this long after the first one came (ms): a short phrase is never held back for more.
pub const PREBUFFER_WAIT_MS: i64 = 300;
/// Silence this long (ms) lets the speaker close.
pub const IDLE_MS: i64 = 5000;

/// A frame of speech, read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Frame<'a> {
    /// Chunk `.0` and its [`CHUNK_BYTES`] of audio.
    Chunk(u32, &'a [u8]),
    End,
    Stop,
}

/// Reads a frame of speech. None if it is another kind or not of a valid size.
pub fn parse(frame: &[u8]) -> Option<Frame<'_>> {
    let (kind, seq, n) = crate::audio::frame_header(frame)?;
    match (kind, seq, n) {
        (SPEAKER_FRAME, STOP_SEQ, 0) => Some(Frame::Stop),
        (SPEAKER_FRAME, _, 0) => Some(Frame::End),
        (SPEAKER_FRAME, STOP_SEQ, _) => None,
        (SPEAKER_FRAME, _, CHUNK_BYTES) => Some(Frame::Chunk(seq, &frame[HEADER_BYTES..])),
        _ => None,
    }
}

/// What became of a frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Took {
    /// Chunk 0: a new utterance.
    Began,
    Queued,
    /// No room: the chunk is dropped.
    Full,
    Ended,
    Stopped,
    /// Of an utterance that is over or cancelled, or a chunk seen before.
    Ignored,
}

/// What the speaker plays next.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pull {
    /// The chunk copied out.
    Chunk,
    /// Nothing yet: 20 ms of silence.
    Silence,
    /// The utterance has been handed out whole.
    Drained,
    /// Nothing came for [`IDLE_MS`]; a later chunk may still.
    Idle,
    /// Stopped or cancelled: cut the sound.
    Stopped,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum State {
    /// No utterance (never one, over, or cancelled).
    Off,
    Live,
    /// The hub said the end: the rest plays.
    Ending,
}

/// An utterance's numbers, for the log.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Stats {
    pub chunks: u32,
    /// Dropped for want of room.
    pub dropped: u32,
    /// Numbers that never came.
    pub missing: u32,
    /// Times it ran dry before the end (a pause of the hub's, or a stall).
    pub dry: u32,
    /// The most chunks buffered.
    pub deepest: usize,
}

/// The speech being received and played.
pub struct Speech {
    ring: Vec<u8>,
    head: usize,
    len: usize,
    state: State,
    /// The number the next chunk should have.
    next: u32,
    /// Enough is buffered: it plays until it runs dry.
    primed: bool,
    /// When the oldest chunk came while not `primed` (ms).
    waiting: i64,
    /// Nothing to play since (ms).
    quiet: i64,
    /// A player has it.
    playing: bool,
    stats: Stats,
}

impl Speech {
    /// The whole buffer at once. None if there is no memory for it.
    pub fn new() -> Option<Speech> {
        let mut ring = Vec::new();
        ring.try_reserve_exact(CAPACITY * CHUNK_BYTES).ok()?;
        ring.resize(CAPACITY * CHUNK_BYTES, 0);
        Some(Speech {
            ring,
            head: 0,
            len: 0,
            state: State::Off,
            next: 0,
            primed: false,
            waiting: 0,
            quiet: 0,
            playing: false,
            stats: Stats::default(),
        })
    }

    /// A frame from the hub at `now` (ms).
    pub fn frame(&mut self, frame: Frame, now: i64) -> Took {
        let (seq, pcm) = match frame {
            Frame::Stop => {
                return if self.cancel() {
                    Took::Stopped
                } else {
                    Took::Ignored
                };
            }
            Frame::End if self.state == State::Live => {
                self.state = State::Ending;
                return Took::Ended;
            }
            Frame::End => return Took::Ignored,
            Frame::Chunk(seq, pcm) => (seq, pcm),
        };
        if seq == 0 {
            self.clear();
            self.state = State::Live;
            self.next = 0;
            self.quiet = now;
            self.stats = Stats::default();
        } else if self.state != State::Live || seq < self.next {
            return Took::Ignored;
        }
        self.stats.missing += seq - self.next;
        self.next = seq + 1; // never STOP_SEQ + 1: `parse` refuses a chunk numbered so
        if self.len == CAPACITY {
            self.stats.dropped += 1;
            return Took::Full;
        }
        if self.len == 0 {
            self.waiting = now;
        }
        let at = (self.head + self.len) % CAPACITY * CHUNK_BYTES;
        self.ring[at..at + CHUNK_BYTES].copy_from_slice(pcm);
        self.len += 1;
        self.stats.chunks += 1;
        self.stats.deepest = self.stats.deepest.max(self.len);
        if seq == 0 {
            Took::Began
        } else {
            Took::Queued
        }
    }

    /// Drops the utterance: nothing more of it plays or is taken. False if there was none.
    pub fn cancel(&mut self) -> bool {
        let was = self.active();
        self.clear();
        self.state = State::Off;
        was
    }

    fn clear(&mut self) {
        (self.head, self.len) = (0, 0);
        self.primed = false;
    }

    /// An utterance is under way (received or played).
    pub fn active(&self) -> bool {
        self.state != State::Off
    }

    /// A player has it (also in a pause, until [`IDLE_MS`]).
    pub fn playing(&self) -> bool {
        self.playing
    }

    /// Something waits and nobody plays it: the caller starts a player, which it then has.
    pub fn claim(&mut self, now: i64) -> bool {
        let due = self.active() && self.len > 0 && !self.playing;
        if due {
            self.playing = true;
            self.quiet = now;
        }
        due
    }

    /// The player is gone before [`Speech::pull`] ended it.
    pub fn release(&mut self) {
        self.playing = false;
    }

    /// The next 20 ms for the speaker into `out` ([`CHUNK_BYTES`]; written only for
    /// [`Pull::Chunk`]). `Drained`, `Idle` and `Stopped` end the player.
    pub fn pull(&mut self, now: i64, out: &mut [u8]) -> Pull {
        if self.state == State::Off {
            self.playing = false;
            return Pull::Stopped;
        }
        if self.len == 0 {
            if self.state == State::Ending {
                self.state = State::Off;
                self.playing = false;
                return Pull::Drained;
            }
            if self.primed {
                self.primed = false;
                self.quiet = now;
                self.stats.dry += 1;
            }
            if now - self.quiet >= IDLE_MS {
                self.playing = false;
                return Pull::Idle;
            }
            return Pull::Silence;
        }
        self.primed |= self.len >= PREBUFFER
            || self.state == State::Ending
            || now - self.waiting >= PREBUFFER_WAIT_MS;
        if !self.primed {
            return Pull::Silence;
        }
        let at = self.head * CHUNK_BYTES;
        out[..CHUNK_BYTES].copy_from_slice(&self.ring[at..at + CHUNK_BYTES]);
        self.head = (self.head + 1) % CAPACITY;
        self.len -= 1;
        Pull::Chunk
    }

    /// The numbers of the latest utterance.
    pub fn stats(&self) -> Stats {
        self.stats
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(seq: u32, pcm: &[u8]) -> Vec<u8> {
        let mut f = alloc::vec![SPEAKER_FRAME];
        f.extend_from_slice(&seq.to_le_bytes());
        f.extend_from_slice(pcm);
        f
    }

    fn put(s: &mut Speech, seq: u32, now: i64) -> Took {
        let f = frame(seq, &[seq as u8; CHUNK_BYTES]);
        s.frame(parse(&f).unwrap(), now)
    }

    /// Pulls once; a chunk's first byte (its number in `put`) or the other answer.
    fn pull(s: &mut Speech, now: i64) -> Result<u8, Pull> {
        let mut out = [0u8; CHUNK_BYTES];
        match s.pull(now, &mut out) {
            Pull::Chunk => Ok(out[0]),
            p => Err(p),
        }
    }

    #[test]
    fn frames_are_a_chunk_an_end_or_a_stop() {
        let pcm = [7u8; CHUNK_BYTES];
        assert_eq!(FRAME_BYTES, 645);
        let f = frame(0x0102_0304, &pcm);
        assert_eq!(f[..5], [3, 4, 3, 2, 1]);
        assert_eq!(parse(&f), Some(Frame::Chunk(0x0102_0304, &pcm)));
        assert_eq!(parse(&frame(9, &[])), Some(Frame::End));
        assert_eq!(parse(&frame(STOP_SEQ, &[])), Some(Frame::Stop));
        // Another size, another kind, a chunk numbered as a stop, a cut header.
        assert_eq!(parse(&frame(1, &pcm[1..])), None);
        assert_eq!(parse(&frame(1, &[0; CHUNK_BYTES + 2])), None);
        assert_eq!(parse(&frame(STOP_SEQ, &pcm)), None);
        assert_eq!(parse(&f[..4]), None);
        let mut other = f.clone();
        other[0] = crate::audio::AUDIO_FRAME;
        assert_eq!(parse(&other), None);
    }

    #[test]
    fn it_plays_once_enough_is_buffered_and_drains_after_the_end() {
        let mut s = Speech::new().unwrap();
        assert!(!s.claim(0));
        assert_eq!(put(&mut s, 0, 0), Took::Began);
        assert!(s.claim(0));
        assert!(!s.claim(0), "one player");
        for i in 1..PREBUFFER as u32 {
            assert_eq!(pull(&mut s, 1), Err(Pull::Silence));
            assert_eq!(put(&mut s, i, 1), Took::Queued);
        }
        for i in 0..PREBUFFER as u8 - 1 {
            assert_eq!(pull(&mut s, 2), Ok(i));
        }
        assert_eq!(s.frame(Frame::End, 2), Took::Ended);
        assert_eq!(pull(&mut s, 2), Ok(PREBUFFER as u8 - 1));
        assert_eq!(pull(&mut s, 2), Err(Pull::Drained));
        assert!(!s.active());
        // Over: only a chunk 0 speaks again.
        assert_eq!(put(&mut s, PREBUFFER as u32, 3), Took::Ignored);
        assert_eq!(s.frame(Frame::End, 3), Took::Ignored);
        assert_eq!(put(&mut s, 0, 3), Took::Began);
        assert!(s.claim(3));
    }

    #[test]
    fn a_short_phrase_waits_only_so_long() {
        let mut s = Speech::new().unwrap();
        put(&mut s, 0, 100);
        assert_eq!(
            pull(&mut s, 100 + PREBUFFER_WAIT_MS - 1),
            Err(Pull::Silence)
        );
        assert_eq!(pull(&mut s, 100 + PREBUFFER_WAIT_MS), Ok(0));
        // With its end known it does not wait at all.
        put(&mut s, 0, 1000);
        s.frame(Frame::End, 1000);
        assert_eq!(pull(&mut s, 1000), Ok(0));
    }

    #[test]
    fn a_pause_between_phrases_is_silence_then_the_speaker_may_close() {
        let mut s = Speech::new().unwrap();
        put(&mut s, 0, 0);
        assert!(s.claim(0));
        assert_eq!(pull(&mut s, 300), Ok(0));
        assert_eq!(pull(&mut s, 320), Err(Pull::Silence));
        // The next phrase fills the buffer again before it plays.
        put(&mut s, 1, 2000);
        assert_eq!(pull(&mut s, 2000), Err(Pull::Silence));
        assert_eq!(pull(&mut s, 2300), Ok(1));
        assert_eq!(pull(&mut s, 2320), Err(Pull::Silence));
        assert_eq!(pull(&mut s, 2320 + IDLE_MS), Err(Pull::Idle));
        assert!(s.active() && !s.playing(), "the utterance is not over");
        assert!(!s.claim(9000), "nothing to play");
        put(&mut s, 2, 20_000);
        assert!(s.claim(20_000));
        assert_eq!(pull(&mut s, 20_000), Err(Pull::Silence));
        assert_eq!(pull(&mut s, 20_300), Ok(2));
        assert_eq!(s.stats().dry, 2);
    }

    #[test]
    fn a_stop_or_a_cancel_cuts_it_until_the_next_utterance() {
        for by_hub in [true, false] {
            let mut s = Speech::new().unwrap();
            for i in 0..20 {
                put(&mut s, i, 0);
            }
            assert!(s.claim(0));
            assert_eq!(pull(&mut s, 0), Ok(0));
            if by_hub {
                assert_eq!(s.frame(Frame::Stop, 1), Took::Stopped);
                assert_eq!(s.frame(Frame::Stop, 1), Took::Ignored);
            } else {
                assert!(s.cancel());
                assert!(!s.cancel());
            }
            // What was on its way is dropped.
            assert_eq!(put(&mut s, 20, 1), Took::Ignored);
            assert_eq!(pull(&mut s, 1), Err(Pull::Stopped));
            assert_eq!(put(&mut s, 0, 2), Took::Began);
            assert!(s.claim(2));
        }
    }

    #[test]
    fn chunk_0_replaces_what_still_plays() {
        let mut s = Speech::new().unwrap();
        for i in 0..20 {
            put(&mut s, i, 0);
        }
        assert!(s.claim(0));
        assert_eq!(pull(&mut s, 0), Ok(0));
        put(&mut s, 0, 1);
        assert!(!s.claim(1), "the same player goes on");
        s.frame(Frame::End, 1);
        assert_eq!(pull(&mut s, 1), Ok(0));
        assert_eq!(pull(&mut s, 1), Err(Pull::Drained));
    }

    #[test]
    fn it_never_grows_and_counts_what_is_lost() {
        let mut s = Speech::new().unwrap();
        for i in 0..CAPACITY as u32 {
            put(&mut s, i, 0);
        }
        assert_eq!(put(&mut s, CAPACITY as u32, 0), Took::Full);
        assert_eq!(s.ring.len(), CAPACITY * CHUNK_BYTES);
        assert_eq!(pull(&mut s, 0), Ok(0));
        // Around the ring's end; a hole in the numbers; one seen before.
        assert_eq!(put(&mut s, CAPACITY as u32 + 3, 0), Took::Queued);
        assert_eq!(put(&mut s, CAPACITY as u32 + 3, 0), Took::Ignored);
        let last = (1..=CAPACITY).map(|_| pull(&mut s, 0).unwrap()).last();
        assert_eq!(last, Some((CAPACITY as u32 + 3) as u8));
        assert_eq!(
            s.stats(),
            Stats {
                chunks: CAPACITY as u32 + 1,
                dropped: 1,
                missing: 2,
                dry: 0,
                deepest: CAPACITY,
            }
        );
    }
}
