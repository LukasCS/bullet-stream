import assert from 'node:assert/strict';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { measure } from '../src/bench.ts';
import { live } from '../src/live.ts';
import { percentile, relay, rig } from '../src/meter.ts';
import { decodeInput, decodeState, encodeInput, encodeState, KINDS } from '../src/transports.ts';
import { HEIGHT, WIDTH, World } from '../src/world.ts';

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

test('the world is the same for the same seed, stays in its box and sends one decimal', () => {
  const a = new World(200, 7);
  const b = new World(200, 7);
  const other = new World(200, 8);
  let last = a.step();
  for (let n = 0; n < 500; n += 1) {
    last = a.step();
    assert.ok(last.bullets.every((bullet) => bullet.x >= 0 && bullet.x <= WIDTH && bullet.y >= 0 && bullet.y <= HEIGHT));
  }
  for (let n = 0; n < 501; n += 1) b.step();
  assert.deepEqual(b.step(), a.step());
  assert.notDeepEqual(other.step().bullets[0], new World(200, 7).step().bullets[0]);
  assert.equal(last.bullets.length, 200);
  assert.deepEqual(last.bullets.map((bullet) => bullet.id).slice(0, 3), [1, 2, 3]);
  assert.ok(last.bullets.every((bullet) => Number.isInteger(Math.round(bullet.x * 10)) && Math.abs(bullet.x * 10 - Math.round(bullet.x * 10)) < 1e-6));
});

test('an input moves the player and is acknowledged once, newest wins', () => {
  const world = new World(1);
  world.input({ seq: 1, dx: 1, dy: 0, sentAt: 100 });
  world.input({ seq: 2, dx: 1, dy: -1, sentAt: 133 });
  world.input({ seq: 1, dx: 0, dy: 0, sentAt: 100 }); // an old input that arrives late
  const state = world.step();
  assert.deepEqual([state.px, state.py, state.ack, state.ackSentAt], [WIDTH / 2 + 12, HEIGHT - 66, 2, 133]);
  for (let n = 0; n < 500; n += 1) world.input({ seq: 3 + n, dx: -1, dy: 1, sentAt: 0 });
  assert.deepEqual([world.px, world.py], [0, HEIGHT], 'the player cannot leave the world');
});

test('protobuf carries the same state as JSON in about half the bytes', () => {
  const world = new World(100);
  const state = world.step();
  state.ack = 41;
  state.ackSentAt = 123456.789;
  const packed = encodeState(state);
  const back = decodeState(packed);
  assert.deepEqual([back.tick, back.ack, back.ackSentAt, back.bullets.length], [1, 41, 123456.789, 100]);
  back.bullets.forEach((bullet, i) => {
    assert.equal(bullet.id, state.bullets[i].id);
    assert.ok(Math.abs(bullet.x - state.bullets[i].x) < 0.001 && Math.abs(bullet.y - state.bullets[i].y) < 0.001, 'a 32-bit float holds a tenth of a pixel');
  });
  const json = Buffer.byteLength(JSON.stringify(state));
  assert.ok(packed.length < json * 0.6 && packed.length > json * 0.3, `${packed.length} bytes against ${json}`);
  const input = { seq: 9, dx: -1, dy: 1, sentAt: 5000.25 };
  assert.deepEqual(decodeInput(encodeInput(input)), input);
});

test('the relay passes every byte and counts both directions exactly', async () => {
  const echo = net.createServer((socket) => socket.on('data', (chunk: Buffer) => socket.write(Buffer.concat([chunk, chunk]))));
  await new Promise<void>((done) => echo.listen(0, '127.0.0.1', done));
  const between = await relay((echo.address() as AddressInfo).port);
  const socket = net.connect(between.port, '127.0.0.1');
  let got = 0;
  socket.on('data', (chunk) => { got += chunk.length; });
  socket.write(Buffer.alloc(70_000, 1));
  while (got < 140_000) await wait(10);
  assert.deepEqual([between.up, between.down, got], [70_000, 140_000, 140_000]);
  socket.destroy();
  await between.close();
  await new Promise((done) => echo.close(done));
});

test('percentile', () => {
  assert.equal(percentile([], 50), 0);
  assert.equal(percentile([5, 1, 3, 2, 4], 50), 3);
  assert.equal(percentile([5, 1, 3, 2, 4], 95), 5);
});

for (const { id, name } of KINDS) {
  test(`${name}: states arrive 30 times a second, they are the world's states, and inputs come back acknowledged`, async () => {
    const one = await rig(id, 50);
    try {
      await wait(1500);
      const { client } = one;
      assert.ok(client.states >= 30 && client.states <= 50, `${client.states} states in 1.5 s`);
      assert.ok(client.latencies.length >= 20, `${client.latencies.length} inputs acknowledged`);
      assert.ok(client.latencies.every((ms) => ms >= 0 && ms < 500), `round trips up to ${Math.max(...client.latencies).toFixed(0)} ms`);
      const last = client.last!;
      assert.equal(last.bullets.length, 50);
      // The bullets do not depend on the inputs, so a fresh world stepped to the same tick must agree.
      const twin = new World(50);
      let expected = twin.step();
      while (expected.tick < last.tick) expected = twin.step();
      last.bullets.forEach((bullet, i) => assert.ok(Math.abs(bullet.x - expected.bullets[i].x) < 0.001 && Math.abs(bullet.y - expected.bullets[i].y) < 0.001, `bullet ${i + 1} at tick ${last.tick}`));
      assert.ok(last.px !== WIDTH / 2 || last.py !== HEIGHT - 60, 'the inputs moved the player');
      assert.ok(one.relay.down > one.relay.up, 'more bytes come down than go up');
    } finally {
      await one.close();
    }
  });
}

test('measured on the wire: JSON costs about twice protobuf, and REST pays for its headers', async () => {
  const [grpc, wsProto, wsJson, rest] = await Promise.all(KINDS.map(({ id }) => measure(id, 100, 1.5)));
  assert.ok(wsJson.down > wsProto.down * 1.6, `WebSocket: JSON ${wsJson.down} B/s, protobuf ${wsProto.down} B/s`);
  assert.ok(Math.abs(grpc.down - wsProto.down) < wsProto.down * 0.15, `gRPC ${grpc.down} B/s, WebSocket + protobuf ${wsProto.down} B/s`);
  assert.ok(rest.up > wsJson.up * 3, `inputs: REST ${rest.up} B/s, WebSocket ${wsJson.up} B/s`);
  assert.ok(rest.down > wsJson.down, 'REST answers carry headers on top of the same JSON');
  for (const row of [grpc, wsProto, wsJson, rest]) assert.ok(row.statesPerSecond > 26 && row.statesPerSecond < 34, `${row.kind}: ${row.statesPerSecond} states a second`);
});

test('the live server: readings every second, a change of bullets, and no way out of site/', async () => {
  const running = await live(0);
  const base = `http://127.0.0.1:${running.port}`;
  try {
    assert.deepEqual(await (await fetch(`${base}/live/info`)).json(), { live: true, bullets: 100, choices: [10, 100, 1000] });
    const events: { bullets: number; readings: { kind: string; down: number; statesPerSecond: number }[] }[] = [];
    const stream = await fetch(`${base}/live/events`);
    const reader = stream.body!.getReader();
    const read = (async () => {
      let text = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        text += Buffer.from(value).toString();
        const parts = text.split('\n\n');
        text = parts.pop()!;
        for (const part of parts) if (part.startsWith('data: ')) events.push(JSON.parse(part.slice(6)));
      }
    })();
    while (events.length < 2) await wait(100);
    assert.deepEqual(events[1].readings.map((r) => r.kind), KINDS.map((kind) => kind.id));
    assert.ok(events[1].readings.every((r) => r.statesPerSecond > 24 && r.statesPerSecond < 36 && r.down > 20_000), JSON.stringify(events[1].readings.map((r) => [r.statesPerSecond, r.down])));
    assert.equal((await fetch(`${base}/live/bullets?count=7`, { method: 'POST' })).status, 400);
    assert.equal((await fetch(`${base}/live/bullets?count=1000`, { method: 'POST' })).status, 204);
    const before = events.length;
    while (events.length < before + 2) await wait(100);
    const newest = events[events.length - 1];
    assert.equal(newest.bullets, 1000);
    assert.ok(newest.readings.every((r) => r.down > 300_000), 'ten times the bullets, about ten times the bytes');
    for (const path of ['/..%2f..%2fpackage.json', '/%2e%2e/package.json', '/../package.json', '/nothing.html']) {
      assert.equal((await fetch(base + path)).status, 404, path);
    }
    await reader.cancel();
    await read;
  } finally {
    await running.close();
  }
});
