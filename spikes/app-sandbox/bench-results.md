Bun 1.4.2

| cold start: read + compile the WASM module | wasi 4.44 ms (+ first VM 2.63 ms) | emscripten 6.96 ms |
| new VM/context per run (create + dispose) | wasi 0.77 ms | emscripten 0.18 ms |
| reuse a VM: compile the function only | wasi 0.04 ms | |
| warm run: reminder firing (3 tool calls), p50 / p95 / guest cpu | wasi 1.50 / 1.86 / 0.30 ms | emscripten 0.56 / 0.73 / 0.35 ms |
| warm run: load mapping 50 rows (1 tool call), p50 / p95 / guest cpu | wasi 1.97 / 2.33 / 0.57 ms | emscripten 0.81 / 1.00 / 0.60 ms |
| compute: 2M loop iterations | wasi 98.7 ms | emscripten 115.8 ms |
| save-time syntax check (parse only) | wasi 1.02 ms | emscripten 0.20 ms |
| memory per idle VM (100 held at once) | wasi 1.44 MB RSS each, QuickJS heap 160.6 KB, linear memory 1.31 MB | emscripten 0.09 MB RSS each |
| 20 reminder runs at once (tools take 10 ms each): total / longest event-loop block | quickjs-wasi | 105.5 ms / 5.49 ms (all ok: true) |
| 20 reminder runs at once (tools take 10 ms each): total / longest event-loop block | quickjs-emscripten (quickjs-ng) | 39.1 ms / 3.77 ms (all ok: true) |
| 20 loads (50 rows) at once: total / longest block | quickjs-wasi | 99.4 ms / 5.82 ms (all ok: true) |
| 20 loads (50 rows) at once: total / longest block | quickjs-emscripten (quickjs-ng) | 18.0 ms / 3.03 ms (all ok: true) |
| 1 busy loop(s), cpuMs 50: total / longest block | quickjs-wasi | 54.8 ms / 51.6 ms (all stopped: true) |
| 20 busy loop(s), cpuMs 50: total / longest block | quickjs-wasi | 1035.2 ms / 54.1 ms (all stopped: true) |
| 1 busy loop(s), cpuMs 50: total / longest block | quickjs-emscripten (quickjs-ng) | 50.7 ms / 50.7 ms (all stopped: true) |
| 20 busy loop(s), cpuMs 50: total / longest block | quickjs-emscripten (quickjs-ng) | 1007.8 ms / 50.4 ms (all stopped: true) |
| 30 runs that allocate ~32 MB each (limit 16 MB): RSS peak / after, vs before | quickjs-wasi | +27.0 MB / +-1.02 MB |
| 30 runs that allocate ~32 MB each (limit 16 MB): RSS peak / after, vs before | quickjs-emscripten (quickjs-ng) | +30.9 MB / +22.5 MB |
