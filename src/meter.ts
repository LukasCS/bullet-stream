// Measuring a transport from outside: a TCP relay that counts every byte in both directions,
// and a "rig" that puts server, relay and client of one transport together.
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { connect, serve } from './transports.ts';
import type { Client, Kind, Server } from './transports.ts';

export interface Relay {
  port: number;
  /** Bytes from the client to the server, and from the server to the client, since the start. */
  up: number;
  down: number;
  close(): Promise<void>;
}

/** Listens on a free port and passes everything to `target`. It counts what the TCP sockets carry: payload, framing and headers of every layer above TCP. */
export function relay(target: number): Promise<Relay> {
  const sockets = new Set<net.Socket>();
  const counts = { up: 0, down: 0 };
  const server = net.createServer((near) => {
    const far = net.connect(target, '127.0.0.1');
    for (const socket of [near, far]) {
      socket.setNoDelay(true);
      sockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => sockets.delete(socket));
    }
    near.on('data', (chunk) => { counts.up += chunk.length; far.write(chunk); });
    far.on('data', (chunk) => { counts.down += chunk.length; near.write(chunk); });
    near.on('close', () => far.destroy());
    far.on('close', () => near.destroy());
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      port: (server.address() as AddressInfo).port,
      get up() { return counts.up; },
      get down() { return counts.down; },
      close: () => new Promise((done) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => done());
      }),
    }));
  });
}

export interface Rig {
  kind: Kind;
  count: number;
  server: Server;
  relay: Relay;
  client: Client;
  close(): Promise<void>;
}

export async function rig(kind: Kind, count: number): Promise<Rig> {
  const server = await serve(kind, count);
  const between = await relay(server.port);
  const client = await connect(kind, between.port);
  return {
    kind, count, server, relay: between, client,
    close: async () => {
      await client.close();
      await between.close();
      await server.close();
    },
  };
}

export function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

export interface Reading {
  kind: Kind;
  bullets: number;
  seconds: number;
  /** Bytes per second on the wire, server to client and client to server. */
  down: number;
  up: number;
  statesPerSecond: number;
  bytesPerState: number;
  /** Milliseconds from sending an input to receiving a state that includes it. */
  latencyP50: number;
  latencyP95: number;
}

/** Takes the difference between two moments of a rig. */
export function reading(of: Rig, before: { up: number; down: number; states: number; latencies: number; at: number }, now = performance.now()): Reading {
  const seconds = (now - before.at) / 1000;
  const states = of.client.states - before.states;
  const down = of.relay.down - before.down;
  const latencies = of.client.latencies.slice(before.latencies);
  return {
    kind: of.kind, bullets: of.count, seconds: Math.round(seconds * 100) / 100,
    down: Math.round(down / seconds), up: Math.round((of.relay.up - before.up) / seconds),
    statesPerSecond: Math.round((states / seconds) * 10) / 10,
    bytesPerState: states ? Math.round(down / states) : 0,
    latencyP50: Math.round(percentile(latencies, 50) * 10) / 10,
    latencyP95: Math.round(percentile(latencies, 95) * 10) / 10,
  };
}

export const mark = (of: Rig) => ({ up: of.relay.up, down: of.relay.down, states: of.client.states, latencies: of.client.latencies.length, at: performance.now() });
