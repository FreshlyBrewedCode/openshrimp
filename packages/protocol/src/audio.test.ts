import { describe, expect, test } from "bun:test";
import {
  AUDIO_FRAME,
  chunkError,
  decodeChunk,
  decodeImaAdpcm,
  encodeAudioFrame,
  encodeImaAdpcm,
  MAX_AUDIO_FRAME,
  parseBinaryFrame,
  pcm16Bytes,
  playbackFrame,
  PLAYBACK_STOP,
} from "./audio.ts";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** 20 ms of a 440 Hz tone at 16 kHz, a quarter of full scale. */
const tone = (n = 320, f = 440, amp = 8000) =>
  Int16Array.from({ length: n }, (_, i) =>
    Math.round(amp * Math.sin((2 * Math.PI * f * i) / 16000)),
  );

describe("audio frames", () => {
  test("playback has its own direction, fixed blocks and two header-only controls", () => {
    const pcm = new Uint8Array(640).fill(0x55);
    const frame = playbackFrame(0x01020304, pcm);
    expect(hex(frame.slice(0, 7))).toBe("03040302015555");
    expect(parseBinaryFrame(frame).ok).toBe(false);
    expect(hex(playbackFrame(1))).toBe("0301000000");
    expect(hex(playbackFrame(PLAYBACK_STOP))).toBe("03ffffffff");
    expect(() => playbackFrame(0, pcm.slice(1))).toThrow();
    expect(() => playbackFrame(PLAYBACK_STOP, pcm)).toThrow();
    expect(() => playbackFrame(-1)).toThrow();
  });

  test("the test vector: kind, little-endian sequence number, the audio as is", () => {
    const frame = encodeAudioFrame(0x01020304, new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd]));
    expect(hex(frame)).toBe("0104030201aabbccdd");
    const r = parseBinaryFrame(frame);
    expect(r.ok && r.chunk.seq).toBe(0x01020304);
    expect(r.ok && hex(r.chunk.audio)).toBe("aabbccdd");
  });

  test("round trip at the limits", () => {
    const audio = new Uint8Array(MAX_AUDIO_FRAME - 5).fill(7);
    const r = parseBinaryFrame(encodeAudioFrame(0xffff_ffff, audio));
    expect(r.ok && r.chunk.seq).toBe(0xffff_ffff);
    expect(r.ok && r.chunk.audio.length).toBe(MAX_AUDIO_FRAME - 5);
    expect(() => encodeAudioFrame(0, new Uint8Array(MAX_AUDIO_FRAME))).toThrow();
    expect(() => encodeAudioFrame(-1, new Uint8Array(2))).toThrow();
  });

  test("refuses what is not an audio chunk", () => {
    expect(parseBinaryFrame(new Uint8Array([AUDIO_FRAME, 0, 0])).ok).toBe(false);
    expect(parseBinaryFrame(new Uint8Array([0x02, 0, 0, 0, 0, 1, 2])).ok).toBe(false);
    expect(parseBinaryFrame(new Uint8Array(MAX_AUDIO_FRAME + 1).fill(1)).ok).toBe(false);
  });

  test("works on a view into a larger buffer (as a WebSocket hands it over)", () => {
    const big = new Uint8Array(32);
    big.set(encodeAudioFrame(5, pcm16Bytes(Int16Array.of(1, -2, 300))), 7);
    const r = parseBinaryFrame(big.subarray(7, 7 + 5 + 6));
    expect(r.ok && r.chunk.seq).toBe(5);
    expect(r.ok && [...decodeChunk("pcm16", r.chunk.audio)]).toEqual([1, -2, 300]);
  });

  test("chunk checks", () => {
    expect(chunkError("pcm16", new Uint8Array(3))).toContain("odd");
    expect(chunkError("pcm16", new Uint8Array(4))).toBeNull();
    expect(chunkError("ima-adpcm", new Uint8Array(3))).toContain("header");
    expect(chunkError("ima-adpcm", new Uint8Array([0, 0, 89, 0]))).toContain("88");
    expect(chunkError("ima-adpcm", new Uint8Array([0, 0, 88, 0, 1]))).toBeNull();
  });
});

describe("IMA ADPCM", () => {
  test("the test vector: header, codes low nibble first", () => {
    const block = encodeImaAdpcm(Int16Array.of(0, 100, 50, -50));
    // Worked by hand from the step tables: codes 0, 7, 7, 15; steps 7 → 16 → 34 → 63.
    expect(hex(block)).toBe("0000000070f7");
    expect([...decodeImaAdpcm(block)]).toEqual([0, 11, 41, -22]);
  });

  test("2 × (n − 4) samples; an odd last sample is dropped", () => {
    expect(encodeImaAdpcm(tone(320)).length).toBe(164);
    expect(decodeImaAdpcm(encodeImaAdpcm(tone(321))).length).toBe(320);
  });

  test("a tone survives the round trip (SNR above 20 dB once the step has adapted)", () => {
    const state = { predictor: 0, index: 0 };
    const pcm = tone(16000);
    const out: number[] = [];
    for (let i = 0; i < pcm.length; i += 320) {
      out.push(...decodeImaAdpcm(encodeImaAdpcm(pcm.subarray(i, i + 320), state)));
    }
    let sig = 0;
    let err = 0;
    for (let i = 1600; i < pcm.length; i++) {
      sig += pcm[i]! ** 2;
      err += (pcm[i]! - out[i]!) ** 2;
    }
    expect(10 * Math.log10(sig / err)).toBeGreaterThan(20);
  });

  test("each block carries its state: a lost block costs only itself", () => {
    const state = { predictor: 0, index: 0 };
    const pcm = tone(3200);
    const blocks = [];
    for (let i = 0; i < pcm.length; i += 320)
      blocks.push(encodeImaAdpcm(pcm.subarray(i, i + 320), state));
    const whole = blocks.map((b) => [...decodeImaAdpcm(b)]);
    // Decoding block 7 alone gives the same samples as in the full stream.
    expect([...decodeImaAdpcm(blocks[7]!)]).toEqual(whole[7]!);
  });
});
