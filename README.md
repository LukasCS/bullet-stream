# Bullet Stream

A game server sends the positions of its bullets 30 times a second. The same messages travel four ways,
and a relay between client and server counts every byte:

| | Transport | Encoding |
|---|---|---|
| gRPC | one call with a stream each way, HTTP/2 | protobuf |
| WebSocket + protobuf | one WebSocket, binary frames | protobuf |
| WebSocket + JSON | one WebSocket, text frames | JSON |
| REST + JSON | HTTP/1.1 keep-alive, a GET and a POST every tick | JSON |

**See the measurements: https://lukascs.github.io/bullet-stream/** (recorded numbers; `npm start` shows all four live on your machine)

![The live page: four lines moving, the table of the last second, the recorded bars](docs/live.png)

## What came out

Measured on 2026-12-10 on Windows x64 with Node 26.13, client and server on one machine over 127.0.0.1, 4 seconds per run.
Bytes are everything the TCP stream carried: payload, framing and headers.

| Bullets | Transport | Bytes/s down | Bytes/s up | Bytes per state | Round trip, median |
|---:|---|---:|---:|---:|---:|
| 10 | gRPC | 5.30 kB | 878 B | 177 B | 16.1 ms |
| 10 | WebSocket + protobuf | 5.01 kB | 573 B | 167 B | 31.5 ms |
| 10 | WebSocket + JSON | 10.8 kB | 1.52 kB | 361 B | 31.7 ms |
| 10 | REST + JSON | 18.7 kB | 7.11 kB | 624 B | 32.2 ms |
| 100 | gRPC | 43.1 kB | 912 B | 1.44 kB | 31.8 ms |
| 100 | WebSocket + protobuf | 42.4 kB | 568 B | 1.41 kB | 31.6 ms |
| 100 | WebSocket + JSON | 89.3 kB | 1.53 kB | 2.98 kB | 31.5 ms |
| 100 | REST + JSON | 97.9 kB | 7.17 kB | 3.25 kB | 32.0 ms |
| 1,000 | gRPC | 450 kB | 1.14 kB | 14.9 kB | 32.1 ms |
| 1,000 | WebSocket + protobuf | 449 kB | 577 B | 14.9 kB | 31.7 ms |
| 1,000 | WebSocket + JSON | 903 kB | 1.52 kB | 30.2 kB | 31.7 ms |
| 1,000 | REST + JSON | 902 kB | 7.05 kB | 30.4 kB | 32.4 ms |

- **The encoding decides, not the transport.** With 1,000 bullets JSON needs 2.0 times the bytes of protobuf on the same WebSocket. gRPC and WebSocket with protobuf are within 1 % of each other.
- **Overhead shows when messages are small.** With 10 bullets REST sends 1.7 times the bytes of a WebSocket with the same JSON on the way down and 4.7 times on the way up: every request and every answer carries HTTP headers.
- **The round trip says nothing about the transports here.** On one machine it is set by the 30 ticks a second (an input waits for the next tick). The one 16 ms median is a run whose two timers happened to be in step. A real network was not measured.

## How it works

- [`proto/bullets.proto`](proto/bullets.proto): the service and three messages (`Input`, `Bullet`, `State`). gRPC and the protobuf WebSocket use the same file.
- [`src/world.ts`](src/world.ts): the world. A seed and no clock, so every transport carries the same states; a test steps a second world to the same tick and compares every bullet.
- [`src/transports.ts`](src/transports.ts): four servers and four clients with one shape (`serve(kind, bullets)`, `connect(kind, port)`).
- [`src/meter.ts`](src/meter.ts): the relay, a plain TCP pass-through that counts both directions. It sits between client and server, so it measures all four the same way and needs nothing from the libraries.
- [`src/bench.ts`](src/bench.ts): 12 runs, one after the other, written to `web/results.json`.
- [`src/live.ts`](src/live.ts): runs all four at once and sends a reading a second to the page (server-sent events).
- [`web/main.ts`](web/main.ts): the charts, drawn as SVG by hand. No chart library.

## Decisions

- **Count on the wire, not in the program.** Counting the bytes of the encoded message would miss HTTP/2 frames, WebSocket frames and HTTP headers, which is the part the transports differ in.
- **Positions with one decimal for everyone.** JSON would otherwise carry 15 digits of a float and look worse than it has to. Protobuf uses 32-bit floats, which hold a tenth of a pixel.
- **REST at its best.** The REST client keeps its connections open and sends only the headers Node adds by itself. A browser sends many more.
- **No compression anywhere.** `permessage-deflate` and gzip are off, so the comparison is of the formats themselves.
- **Latency is measured from the inside.** Each input carries the client's clock; the server echoes the newest one it applied in every state.
- **Chart colours follow the transport** in every chart and the legend, and were run through a palette check for colour-blind separation and contrast on the dark surface.

## Run it

Needs Node 24.2 or newer.

```
npm ci
npm test            # 11 tests, about 15 seconds
npm run bench       # 12 runs of 4 seconds, writes web/results.json
npm run build       # writes site/
npm start           # http://localhost:4064 with the live chart; Ctrl+C stops it
```

## How it was checked

- `npm test`: 11 tests. The world is deterministic; protobuf round trip; the relay counts 70,000 bytes up and 140,000 down exactly; each transport delivers about 30 states a second that match the world tick by tick, and acknowledges inputs; on the wire JSON costs more than 1.6 times protobuf and REST more than 3 times a WebSocket on the way up; the live server sends readings, changes the bullet count, and serves nothing outside `site/`.
- `python tools/see_it_run.py`: 35 checks in Chrome. It starts the live server, waits for the lines, reads all four transports under the crosshair (pointer and arrow keys), switches to 1,000 bullets and sees about ten times the bytes, compares bars with the table, then stops the server and checks the recorded page.
- Both run on every push.

## Limits

- One machine, loopback. No packet loss, no delay, no congestion: nothing here shows how HTTP/2 and WebSocket behave on a bad network.
- One client per server. Nothing is said about many connections.
- Bytes only. CPU time of encoding and decoding was not measured.
- No compression (see above). With it, JSON's gap would shrink; by how much was not measured.
- Timers on Windows are coarse, so single states arrive up to about 15 ms late; the 95 % column shows it. Averages hold at 30 a second.
- A browser cannot speak gRPC directly, so the page reads the numbers; it is not itself a gRPC client.

## License

MIT, see [LICENSE](LICENSE).
