// Spike #9 test server. The board connects, says `hello`, and then this server drives a scripted
// run over the socket: every message is `{"detail"|"pane": text, "seq": n, "phase": label}`, the board
// redraws the detail line (or the orange pane) and answers with a `drawn` event that carries its own
// receipt-to-flush time and its free heap. We log the round trip (send -> ack back) and a summary per
// phase. Run for the test only:
//   OPENSHRIMP_WS_HOST=<lan address> bun ws-test-server.ts      (port 7979, OPENSHRIMP_WS_PORT)
// It must listen on a LAN address for the board to reach it; the default is loopback.
//
// OPENSHRIMP_WS_SCENARIO: `full` (default) runs the phases below, then ticks twice a second;
// `ticks` only ticks (used after a restart, to time the reconnect).
// OPENSHRIMP_WS_SOAK_S: length of the final steady-traffic phase (default 240 s).

const host = process.env.OPENSHRIMP_WS_HOST ?? "127.0.0.1";
const port = Number(process.env.OPENSHRIMP_WS_PORT ?? 7979);
const scenario = process.env.OPENSHRIMP_WS_SCENARIO ?? "full";
const soakS = Number(process.env.OPENSHRIMP_WS_SOAK_S ?? 240);

type Sent = { t: number; phase: string };
type Stat = { rtt: number[]; dev: number[]; redraw: number[]; free: number[]; min: number[] };
type Conn = {
  seq: number;
  sent: Map<number, Sent>;
  stats: Map<string, Stat>;
  alive: boolean;
  phase: string;
  started: boolean;
};

const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 23), ...a);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (v: number[], p: number) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? s[Math.floor(((s.length - 1) * p) / 100)] : NaN;
};

function send(ws: Bun.ServerWebSocket<Conn>, body: Record<string, unknown>) {
  const c = ws.data;
  const seq = ++c.seq;
  c.sent.set(seq, { t: performance.now(), phase: c.phase });
  ws.send(JSON.stringify({ ...body, seq, phase: c.phase }));
}

function summary(c: Conn, phase: string) {
  const s = c.stats.get(phase);
  if (!s || s.rtt.length === 0) return;
  const f = (x: number, d = 1) => (Number.isNaN(x) ? "?" : x.toFixed(d));
  log(
    `SUMMARY|${phase}|acks=${s.rtt.length}|rtt_ms_p50=${f(pct(s.rtt, 50))}|p95=${f(pct(s.rtt, 95))}|max=${f(Math.max(...s.rtt))}` +
      `|device_rx_to_drawn_ms_p50=${f(pct(s.dev, 50) / 1000)}|p95=${f(pct(s.dev, 95) / 1000)}|max=${f(Math.max(...s.dev) / 1000)}` +
      `|redraw_ms_p50=${f(pct(s.redraw, 50) / 1000)}|free_first=${s.free[0]}|free_last=${s.free[s.free.length - 1]}|min_free_last=${s.min[s.min.length - 1]}`,
  );
}

/// Sends `n` messages `every` ms apart (0 = back to back), then logs the phase summary after a
/// short wait for the last acks.
async function phase(
  ws: Bun.ServerWebSocket<Conn>,
  name: string,
  n: number,
  every: number,
  make: (i: number) => Record<string, unknown>,
) {
  const c = ws.data;
  c.phase = name;
  log(`PHASE|${name}|n=${n}|every_ms=${every}`);
  const t0 = performance.now();
  for (let i = 0; i < n && c.alive; i++) {
    send(ws, make(i));
    if (every > 0) {
      // Absolute schedule: no drift from the time spent sending.
      await sleep(Math.max(0, t0 + (i + 1) * every - performance.now()));
    }
  }
  await sleep(600);
  summary(c, name);
}

const text = (tag: string) => (i: number) => ({ detail: `${tag} ${i + 1} · ${new Date().toTimeString().slice(0, 8)}` });
const paneText = (i: number) => ({ pane: `docs ${i % 100}` });

async function runFull(ws: Bun.ServerWebSocket<Conn>) {
  const c = ws.data;
  c.phase = "idle-open";
  send(ws, { detail: "hello from the hub", ps: "min" });
  log("PHASE|idle-open|20 s without messages");
  await sleep(20_000);
  await phase(ws, "lat-ps-min", 120, 200, text("min"));
  c.phase = "lat-ps-none";
  send(ws, { ps: "none" });
  await sleep(1000);
  await phase(ws, "lat-ps-none", 120, 200, text("none"));
  send(ws, { ps: "min" });
  await sleep(500);
  await phase(ws, "rate2", 60, 500, text("r2"));
  await phase(ws, "rate5", 150, 200, text("r5"));
  await phase(ws, "pane5", 100, 200, paneText);
  // Bursts: 20 messages back to back, five times, 4 s apart.
  for (let b = 0; b < 5 && c.alive; b++) {
    await phase(ws, `burst${b + 1}`, 20, 0, text(`b${b + 1}`));
    await sleep(3400);
  }
  await phase(ws, "soak", soakS * 2, 500, (i) => (i % 4 === 3 ? paneText(i) : text("soak")(i)));
  log("SCENARIO DONE");
  await ticks(ws);
}

async function ticks(ws: Bun.ServerWebSocket<Conn>) {
  const c = ws.data;
  c.phase = "ticks";
  let n = 0;
  while (c.alive) {
    send(ws, text("tick")(n++));
    await sleep(500);
  }
}

const server = Bun.serve<Conn>({
  hostname: host,
  port,
  fetch(req, srv) {
    const data: Conn = { seq: 0, sent: new Map(), stats: new Map(), alive: true, phase: "hello", started: false };
    if (srv.upgrade(req, { data })) return;
    return new Response("openshrimp spike #9 ws test server\n");
  },
  websocket: {
    open(ws) {
      // The script starts when the device's `hello` arrives, not at open: a message sent the moment the
      // socket opens (in the same TCP segment as the handshake reply) reached the board ~10 s late.
      log("open");
    },
    message(ws, msg) {
      const text = typeof msg === "string" ? msg : new TextDecoder().decode(msg);
      let m: { type?: string; kind?: string; seq?: number; rx_to_drawn_us?: number; redraw_us?: number; free?: number; min_free?: number };
      try {
        m = JSON.parse(text);
      } catch {
        log("non-json", text.slice(0, 80));
        return;
      }
      if (m.type === "hello") {
        log("hello", text);
        if (!ws.data.started) {
          ws.data.started = true;
          if (scenario === "ticks") void ticks(ws);
          else void runFull(ws);
        }
      }
      else if (m.kind === "drawn" && m.seq !== undefined) {
        const now = performance.now();
        const sent = ws.data.sent.get(m.seq);
        ws.data.sent.delete(m.seq);
        if (!sent) return;
        const rtt = now - sent.t;
        let s = ws.data.stats.get(sent.phase);
        if (!s) ws.data.stats.set(sent.phase, (s = { rtt: [], dev: [], redraw: [], free: [], min: [] }));
        s.rtt.push(rtt);
        s.dev.push(m.rx_to_drawn_us ?? NaN);
        s.redraw.push(m.redraw_us ?? NaN);
        s.free.push(m.free ?? NaN);
        s.min.push(m.min_free ?? NaN);
        if (m.seq % 25 === 1) {
          log(`RTT|seq=${m.seq}|phase=${sent.phase}|send_to_ack_ms=${rtt.toFixed(1)}|device_rx_to_drawn_us=${m.rx_to_drawn_us}|free=${m.free}|min_free=${m.min_free}`);
        }
      } else log("message", text.slice(0, 120));
    },
    close(ws, code) {
      ws.data.alive = false;
      log("close", code);
    },
  },
});

log(`listening on port ${server.port}, scenario ${scenario}`);
