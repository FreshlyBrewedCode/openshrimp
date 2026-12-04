// Spike #9 test server: the board connects, says `hello`, and gets a `detail` text to show, then a
// changing one every few seconds. The board answers each with a `drawn` event; we log the round
// trip (send -> drawn on screen -> ack back). Run for the test only:
//   OPENSHRIMP_WS_HOST=<lan address> bun ws-test-server.ts      (port 7979, OPENSHRIMP_WS_PORT)
// It must listen on a LAN address for the board to reach it; the default is loopback.

const host = process.env.OPENSHRIMP_WS_HOST ?? "127.0.0.1";
const port = Number(process.env.OPENSHRIMP_WS_PORT ?? 7979);
const everyMs = Number(process.env.OPENSHRIMP_WS_EVERY_MS ?? 3000);

type Conn = { seq: number; sent: Map<number, number>; timer?: ReturnType<typeof setInterval> };

const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 23), ...a);

function send(ws: Bun.ServerWebSocket<Conn>, detail: string) {
  const seq = ++ws.data.seq;
  ws.data.sent.set(seq, performance.now());
  ws.send(JSON.stringify({ detail, seq }));
}

const server = Bun.serve<Conn>({
  hostname: host,
  port,
  fetch(req, srv) {
    if (srv.upgrade(req, { data: { seq: 0, sent: new Map() } })) return;
    return new Response("openshrimp spike #9 ws test server\n");
  },
  websocket: {
    open(ws) {
      log("open");
      send(ws, "hello from the hub");
      let n = 0;
      ws.data.timer = setInterval(() => {
        n += 1;
        const t = new Date().toTimeString().slice(0, 8);
        send(ws, `tick ${n} · ${t}`);
      }, everyMs);
    },
    message(ws, msg) {
      const text = typeof msg === "string" ? msg : new TextDecoder().decode(msg);
      let m: { type?: string; kind?: string; seq?: number; rx_to_drawn_us?: number };
      try {
        m = JSON.parse(text);
      } catch {
        log("non-json", text.slice(0, 80));
        return;
      }
      if (m.type === "hello") log("hello", text);
      else if (m.kind === "drawn" && m.seq !== undefined) {
        const t0 = ws.data.sent.get(m.seq);
        ws.data.sent.delete(m.seq);
        const rtt = t0 === undefined ? "?" : (performance.now() - t0).toFixed(1);
        log(`RTT|seq=${m.seq}|send_to_ack_ms=${rtt}|device_rx_to_drawn_us=${m.rx_to_drawn_us}`);
      } else log("message", text.slice(0, 120));
    },
    close(ws, code) {
      clearInterval(ws.data.timer);
      log("close", code);
    },
  },
});

log(`listening on port ${server.port}`);
