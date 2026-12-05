| content | mode | frames | pacing p50 / p99 / max ms | late >5 ms | busy p50 / max ms | render p50 ms | write starts after, p50 ms | write span p50 / p99 / max ms | KB sent | (a) chance per frame, rows scan | (b) chance per frame, columns scan (R to L) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| edge-white | T0 | 1050 | 33.0 / 34.0 / 67.0 | 0.10 % | 22.6 / 22.7 | 4.25 | 1.11 | 21.39 / 21.42 / 21.44 | 397 | 44 % | >95 % (the whole picture is rewritten across the pass) |
| edge-white | T5 | 1050 | 33.0 / 34.0 / 68.0 | 0.19 % | 14.8 / 18.0 | 4.35 | 0.79 | 13.95 / 13.96 / 13.97 | 397 | 0 % | >95 % (the whole picture is rewritten across the pass) |
| edge-white | E1 | 1050 | 33.0 / 34.0 / 67.0 | 0.19 % | 1.5 / 2.5 | 0.28 | 0.28 | 1.17 / 1.26 / 1.79 | 19 | 11 % | ~100 %; the boundary is slanted over 34 columns |
| edge-white | E1h | 1050 | 33.0 / 34.0 / 67.0 | 0.19 % | 1.0 / 1.4 | 0.28 | 0.28 | 0.64 / 0.69 / 0.76 | 19 | 8 % | ~100 %; the boundary is slanted over 18 columns |
| edge-white | E2 | 1050 | 33.0 / 34.0 / 67.0 | 0.38 % | 16.2 / 16.6 | 0.33 | 0.34 | 15.77 / 15.78 / 15.78 | 19 | 99 % | ~100 % (write runs against the scan); 7 % if the scan were left to right |
| edge-white | E2r | 1050 | 33.0 / 34.0 / 67.0 | 0.19 % | 16.2 / 16.5 | 0.33 | 0.34 | 15.77 / 15.77 / 15.78 | 19 | 99 % | 7 % (write runs with the scan) |
| edge-white | E3a | 1050 | 33.0 / 34.0 / 67.0 | 0.19 % | 2.6 / 2.8 | 0.52 | 0.52 | 2.05 / 2.15 / 2.16 | 36 | 20 % | ~100 %; the boundary is slanted over 59 columns |
| edge-white | E3b | 1050 | 33.0 / 34.0 / 68.0 | 0.38 % | 3.7 / 3.7 | 0.75 | 0.75 | 2.92 / 2.92 / 2.93 | 53 | 29 % | ~100 %; the boundary is slanted over 84 columns |
| edge-white | E3c | 1050 | 33.0 / 34.0 / 68.0 | 0.19 % | 5.8 / 5.9 | 1.20 | 1.20 | 4.57 / 4.66 / 4.66 | 85 | 46 % | ~100 %; the boundary is slanted over 131 columns |
| edge-white | E4 | 1050 | 17.0 / 18.0 / 51.3 | 0.10 % | 1.0 / 2.2 | 0.19 | 0.19 | 0.78 / 0.88 / 1.58 | 12 | 7 % | ~100 %; the boundary is slanted over 23 columns |
| edge-white | E34 | 1050 | 17.0 / 17.0 / 49.9 | 0.10 % | 2.1 / 2.7 | 0.42 | 0.42 | 1.65 / 1.65 / 1.97 | 29 | 16 % | ~100 %; the boundary is slanted over 47 columns |
| edge-orange | T0 | 1050 | 33.0 / 34.0 / 68.0 | 0.29 % | 22.6 / 22.7 | 4.23 | 1.10 | 21.39 / 21.42 / 21.43 | 397 | 44 % | >95 % (the whole picture is rewritten across the pass) |
| edge-orange | E1 | 1050 | 33.0 / 34.0 / 68.0 | 0.19 % | 1.5 / 2.4 | 0.28 | 0.28 | 1.17 / 1.26 / 1.68 | 19 | 11 % | ~100 %; the boundary is slanted over 34 columns |
| edge-orange | E2 | 1050 | 33.0 / 34.0 / 67.0 | 0.19 % | 16.2 / 16.5 | 0.33 | 0.34 | 15.77 / 15.78 / 15.78 | 19 | 99 % | ~100 % (write runs against the scan); 7 % if the scan were left to right |
| edge-orange | E2r | 1050 | 33.0 / 34.0 / 67.0 | 0.19 % | 16.2 / 16.5 | 0.33 | 0.34 | 15.77 / 15.78 / 15.78 | 19 | 99 % | 7 % (write runs with the scan) |
| edge-orange | E3b | 1050 | 33.0 / 34.0 / 68.0 | 0.19 % | 3.7 / 3.8 | 0.75 | 0.75 | 2.92 / 2.92 / 3.01 | 53 | 29 % | ~100 %; the boundary is slanted over 84 columns |
| edge-orange | E4 | 1050 | 17.0 / 18.0 / 50.8 | 0.10 % | 1.0 / 2.2 | 0.18 | 0.19 | 0.78 / 0.78 / 1.57 | 12 | 7 % | ~100 %; the boundary is slanted over 23 columns |
| vedge | T0 | 1050 | 33.0 / 34.0 / 50.5 | 0.10 % | 22.1 / 22.5 | 4.30 | 0.64 | 21.39 / 21.43 / 21.44 | 397 | 44 % | >95 % (the whole picture is rewritten across the pass) |
| vedge | E1 | 1050 | 33.0 / 34.0 / 67.0 | 0.19 % | 2.3 / 3.0 | 0.28 | 0.28 | 1.99 / 2.00 / 2.44 | 19 | 71 % | 17 % |
| vedge | E2 | 1050 | 33.0 / 34.0 / 67.0 | 0.29 % | 2.0 / 3.2 | 0.57 | 0.58 | 1.36 / 1.54 / 2.02 | 19 | 75 % | 13 % (either direction) |
| vedge | E2r | 1050 | 33.0 / 34.0 / 68.0 | 0.29 % | 2.0 / 3.3 | 0.57 | 0.57 | 1.35 / 1.64 / 2.08 | 19 | 75 % | 13 % (either direction) |
| vedge | E3b | 1050 | 33.0 / 34.0 / 68.0 | 0.38 % | 4.5 / 4.6 | 0.74 | 0.74 | 3.68 / 3.78 / 3.78 | 53 | 61 % | 27 % |
| morph | T0 | 1050 | 33.0 / 35.0 / 52.1 | 0.10 % | 28.2 / 30.4 | 21.83 | 3.77 | 23.94 / 25.98 / 26.00 | 397 | 59 % | >95 % (the whole picture is rewritten across the pass) |
| morph | T5 | 1050 | 50.0 / 51.0 / 53.0 | 0.00 % | 34.5 / 37.2 | 24.55 | 17.27 | 16.02 / 17.54 / 23.59 | 397 | 12 % | >95 % (the whole picture is rewritten across the pass) |
| morph | E1f | 1050 | 33.0 / 35.0 / 61.6 | 0.10 % | 29.3 / 31.5 | 22.24 | 0.79 | 27.55 / 30.23 / 30.25 | 397 | 81 % | >95 % (the whole picture is rewritten across the pass) |
| morph | E1l | 1050 | 33.0 / 34.0 / 56.5 | 0.10 % | 28.8 / 31.8 | 21.97 | 3.81 | 24.60 / 27.34 / 27.35 | 397 | 63 % | >95 % (the whole picture is rewritten across the pass) |
| morph | E2 | 1050 | 36.1 / 39.2 / 40.0 | 27.33 % | 35.9 / 39.1 | 30.52 | 7.43 | 28.18 / 31.11 / 31.15 | 397 | 84 % | >95 % (the whole picture is rewritten across the pass) |
| morph | E2r | 1050 | 36.1 / 39.3 / 56.0 | 30.29 % | 36.0 / 39.2 | 30.56 | 5.45 | 30.08 / 32.77 / 32.81 | 397 | 96 % | >95 % (the whole picture is rewritten across the pass) |
