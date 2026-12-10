// The benchmark: every transport with 10, 100 and 1,000 bullets, one after the other.
//   node src/bench.ts [seconds per run] [output file]
// Prints a table and writes the readings as JSON (default: web/results.json).
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import { mark, reading, rig } from './meter.ts';
import type { Reading } from './meter.ts';
import { KINDS } from './transports.ts';
import { TICK_HZ } from './world.ts';

export const BULLETS = [10, 100, 1000];
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

export async function measure(kind: Reading['kind'], bullets: number, seconds: number): Promise<Reading> {
  const one = await rig(kind, bullets);
  try {
    await wait(700); // connection set-up and the first ticks are not what is compared
    const before = mark(one);
    await wait(seconds * 1000);
    return reading(one, before);
  } finally {
    await one.close();
  }
}

async function main() {
  const seconds = Number(process.argv[2] ?? 4);
  const out = process.argv[3] ?? 'web/results.json';
  const readings: Reading[] = [];
  for (const bullets of BULLETS) {
    for (const { id, name } of KINDS) {
      const row = await measure(id, bullets, seconds);
      readings.push(row);
      console.log(`${String(bullets).padStart(5)} bullets  ${name.padEnd(22)} ${String(row.down).padStart(9)} B/s down ${String(row.up).padStart(7)} B/s up  ${String(row.bytesPerState).padStart(6)} B/state  ${row.statesPerSecond.toFixed(1).padStart(5)} states/s  p50 ${row.latencyP50.toFixed(1).padStart(5)} ms  p95 ${row.latencyP95.toFixed(1).padStart(5)} ms`);
    }
  }
  const results = {
    measuredAt: new Date().toISOString(),
    where: `${os.type()} ${os.arch()}, Node ${process.version}, client and server on one machine over 127.0.0.1`,
    tickHz: TICK_HZ,
    secondsPerRun: seconds,
    readings,
  };
  writeFileSync(out, `${JSON.stringify(results, null, 1)}\n`);
  console.log(`wrote ${out}`);
}

if (import.meta.main) await main();
