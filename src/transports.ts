// The same game, served and played over four transports:
//   grpc       one gRPC call with a stream each way (protobuf over HTTP/2)
//   ws-proto   one WebSocket, the same protobuf messages as binary frames
//   ws-json    one WebSocket, the messages as JSON text
//   rest-json  plain HTTP/1.1 with keep-alive: the client asks for the state and posts its input, every tick
// Every server and client here has the same shape, so the benchmark and the live chart treat them alike.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import grpc from '@grpc/grpc-js';
import protoLoader from '@grpc/proto-loader';
import protobuf from 'protobufjs';
import { WebSocket, WebSocketServer } from 'ws';
import type { Kind } from './kinds.ts';
import { every, TICK_MS, World } from './world.ts';
import type { Input, State } from './world.ts';

export { KINDS } from './kinds.ts';
export type { Kind } from './kinds.ts';

const PROTO = fileURLToPath(new URL('../proto/bullets.proto', import.meta.url));
const root = protobuf.loadSync(PROTO);
const StateType = root.lookupType('bullets.State');
const InputType = root.lookupType('bullets.Input');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const grpcPackage = grpc.loadPackageDefinition(protoLoader.loadSync(PROTO, { keepCase: false, defaults: true })) as any;

export const encodeState = (state: State): Uint8Array => StateType.encode(StateType.fromObject(state)).finish();
export const decodeState = (bytes: Uint8Array): State => StateType.toObject(StateType.decode(bytes), { defaults: true, arrays: true }) as State;
export const encodeInput = (input: Input): Uint8Array => InputType.encode(InputType.fromObject(input)).finish();
export const decodeInput = (bytes: Uint8Array): Input => InputType.toObject(InputType.decode(bytes), { defaults: true }) as Input;

export interface Server {
  port: number;
  close(): Promise<void>;
}

export interface Client {
  /** States received so far. */
  states: number;
  /** Milliseconds from sending an input to receiving a state that includes it; one entry per input seen. */
  latencies: number[];
  /** The newest state, for anyone who wants to draw it. */
  last: State | null;
  close(): Promise<void>;
}

// ------------------------------------------------------------------ servers

function serveGrpc(count: number): Promise<Server> {
  const server = new grpc.Server();
  server.addService(grpcPackage.bullets.Game.service, {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    play(call: any) {
      const world = new World(count);
      call.on('data', (input: Input) => world.input(input));
      const stop = every(TICK_MS, () => call.write(world.step()));
      call.on('end', () => { stop(); call.end(); });
      call.on('cancelled', stop);
      call.on('error', stop);
    },
  });
  return new Promise((resolve, reject) => {
    server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (error, port) => {
      if (error) return reject(error);
      resolve({ port, close: async () => server.forceShutdown() });
    });
  });
}

function serveWs(count: number, binary: boolean): Promise<Server> {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, perMessageDeflate: false });
  const stops = new Set<() => void>();
  wss.on('connection', (socket) => {
    const world = new World(count);
    socket.on('message', (data, isBinary) => {
      world.input(isBinary ? decodeInput(data as Buffer) : JSON.parse(data.toString()));
    });
    const stop = every(TICK_MS, () => {
      const state = world.step();
      socket.send(binary ? encodeState(state) : JSON.stringify(state));
    });
    stops.add(stop);
    socket.on('close', () => { stop(); stops.delete(stop); });
    socket.on('error', () => {});
  });
  return new Promise((resolve) => {
    wss.on('listening', () => resolve({
      port: (wss.address() as AddressInfo).port,
      close: () => new Promise((done) => {
        for (const stop of stops) stop();
        for (const socket of wss.clients) socket.terminate();
        wss.close(() => done());
      }),
    }));
  });
}

function serveRest(count: number): Promise<Server> {
  const world = new World(count);
  let latest = JSON.stringify(world.step());
  const stop = every(TICK_MS, () => { latest = JSON.stringify(world.step()); });
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/state') {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(latest) });
      res.end(latest);
    } else if (req.method === 'POST' && req.url === '/input') {
      let body = '';
      req.on('data', (part) => { body += part; });
      req.on('end', () => {
        try { world.input(JSON.parse(body)); res.writeHead(204).end(); } catch { res.writeHead(400).end(); }
      });
    } else {
      res.writeHead(404).end();
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      port: (server.address() as AddressInfo).port,
      close: () => new Promise((done) => {
        stop();
        server.close(() => done());
        server.closeAllConnections();
      }),
    }));
  });
}

export function serve(kind: Kind, count: number): Promise<Server> {
  if (kind === 'grpc') return serveGrpc(count);
  if (kind === 'rest-json') return serveRest(count);
  return serveWs(count, kind === 'ws-proto');
}

// ------------------------------------------------------------------ clients

/** What every client does with a state: count it, and measure the round trip of the newest input it includes. */
function tracker() {
  const client = { states: 0, latencies: [] as number[], last: null as State | null };
  let seenAck = 0;
  let seenTick = 0;
  const onState = (state: State) => {
    if (state.tick <= seenTick) return; // REST can fetch the same tick twice
    seenTick = state.tick;
    client.states += 1;
    client.last = state;
    if (state.ack > seenAck) {
      seenAck = state.ack;
      client.latencies.push(performance.now() - state.ackSentAt);
    }
  };
  let seq = 0;
  // The player wanders: a new direction every half second.
  const nextInput = (): Input => {
    seq += 1;
    const phase = Math.floor(seq / 15) % 4;
    return { seq, dx: phase === 0 ? 1 : phase === 2 ? -1 : 0, dy: phase === 1 ? -1 : phase === 3 ? 1 : 0, sentAt: performance.now() };
  };
  return { client, onState, nextInput };
}

function connectGrpc(port: number): Promise<Client> {
  const { client, onState, nextInput } = tracker();
  const stub = new grpcPackage.bullets.Game(`127.0.0.1:${port}`, grpc.credentials.createInsecure());
  const call = stub.play();
  call.on('data', onState);
  call.on('error', () => {}); // cancelling at the end is reported as an error
  const stop = every(TICK_MS, () => call.write(nextInput()));
  return Promise.resolve({ ...client, get states() { return client.states; }, get last() { return client.last; }, latencies: client.latencies,
    close: async () => { stop(); call.cancel(); stub.close(); } });
}

function connectWs(port: number, binary: boolean): Promise<Client> {
  const { client, onState, nextInput } = tracker();
  const socket = new WebSocket(`ws://127.0.0.1:${port}`, { perMessageDeflate: false });
  socket.on('message', (data, isBinary) => onState(isBinary ? decodeState(data as Buffer) : JSON.parse(data.toString())));
  socket.on('error', () => {});
  let stop = () => {};
  return new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.once('open', () => {
      stop = every(TICK_MS, () => {
        if (socket.readyState !== WebSocket.OPEN) return;
        const input = nextInput();
        socket.send(binary ? encodeInput(input) : JSON.stringify(input));
      });
      resolve({ get states() { return client.states; }, get last() { return client.last; }, latencies: client.latencies,
        close: () => new Promise((done) => { stop(); socket.once('close', () => done()); socket.close(); }) });
    });
  });
}

function connectRest(port: number): Promise<Client> {
  const { client, onState, nextInput } = tracker();
  const agent = new http.Agent({ keepAlive: true, maxSockets: 2 });
  const base = { host: '127.0.0.1', port, agent };
  const stop = every(TICK_MS, () => {
    http.get({ ...base, path: '/state' }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (part) => { body += part; });
      res.on('end', () => { if (res.statusCode === 200) onState(JSON.parse(body)); });
    }).on('error', () => {});
    const body = JSON.stringify(nextInput());
    const post = http.request({ ...base, path: '/input', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (res) => res.resume());
    post.on('error', () => {});
    post.end(body);
  });
  return Promise.resolve({ get states() { return client.states; }, get last() { return client.last; }, latencies: client.latencies,
    close: async () => { stop(); agent.destroy(); } });
}

export function connect(kind: Kind, port: number): Promise<Client> {
  if (kind === 'grpc') return connectGrpc(port);
  if (kind === 'rest-json') return connectRest(port);
  return connectWs(port, kind === 'ws-proto');
}
