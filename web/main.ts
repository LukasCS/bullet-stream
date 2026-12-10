import { KINDS } from '../src/kinds.ts';
import type { Kind } from '../src/kinds.ts';
import type { Reading } from '../src/meter.ts';
import { HEIGHT, TICK_MS, WIDTH, World } from '../src/world.ts';

interface Results {
  measuredAt: string;
  where: string;
  tickHz: number;
  secondsPerRun: number;
  readings: Reading[];
}
interface LivePoint { at: number; readings: Reading[] }

const SVG = 'http://www.w3.org/2000/svg';
// Colour follows the transport, in every chart and in the legend.
const COLOR: Record<Kind, string> = { grpc: 'var(--series-1)', 'ws-proto': 'var(--series-2)', 'ws-json': 'var(--series-3)', 'rest-json': 'var(--series-4)' };
const NAME = Object.fromEntries(KINDS.map((kind) => [kind.id, kind.name])) as Record<Kind, string>;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
function s(tag: string, attrs: Record<string, string | number> = {}, text?: string) {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  if (text !== undefined) node.textContent = text;
  return node;
}

export function bytes(n: number): string {
  if (n < 1000) return `${Math.round(n)} B`;
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 2 : n < 1e5 ? 1 : 0)} kB`;
  return `${(n / 1e6).toFixed(2)} MB`;
}
const times = (a: number, b: number) => (a / b).toFixed(a / b < 10 ? 1 : 0);

// ------------------------------------------------------------------ the tooltip (one for every chart)

const tip = $('tip');
function showTip(x: number, y: number, head: string, rows: { color?: string; value: string; what: string }[]) {
  tip.replaceChildren(h('div', { className: 'head' }, head), ...rows.map((row) => {
    const line = h('div', { className: 'row' });
    if (row.color) {
      const key = h('span', { className: 'line-key' });
      key.style.borderColor = row.color;
      line.append(key);
    }
    line.append(h('span', { className: 'what' }, row.what), h('strong', {}, row.value));
    return line;
  }));
  tip.hidden = false;
  const box = tip.getBoundingClientRect();
  tip.style.left = `${Math.max(8, Math.min(innerWidth - box.width - 8, x + 14))}px`;
  tip.style.top = `${Math.max(8, y - box.height - 12 < 8 ? y + 18 : y - box.height - 12)}px`;
}
const hideTip = () => { tip.hidden = true; };

// ------------------------------------------------------------------ bars: one value per transport

function bars(host: HTMLElement, rows: { kind: Kind; value: number; more: { value: string; what: string }[] }[], label: string) {
  const width = 520, rowHeight = 40, left = 168, right = 84, thick = 20;
  const height = rows.length * rowHeight + 6;
  const most = Math.max(...rows.map((row) => row.value), 1);
  const svg = s('svg', { viewBox: `0 0 ${width} ${height}`, role: 'group', 'aria-label': label });
  rows.forEach((row, i) => {
    const y = i * rowHeight + 3;
    const long = Math.max(2, ((width - left - right) * row.value) / most);
    const text = `${bytes(row.value)}/s`;
    const group = s('g', { class: 'bar', tabindex: 0, role: 'img', 'aria-label': `${NAME[row.kind]}: ${text}` });
    group.dataset.kind = row.kind;
    group.dataset.value = String(row.value);
    const top = y + (rowHeight - thick) / 2;
    const r = Math.min(4, long / 2);
    // Square at the baseline, rounded at the data end.
    const mark = s('path', { class: 'mark', fill: COLOR[row.kind], d: `M${left},${top}h${long - r}a${r},${r} 0 0 1 ${r},${r}v${thick - 2 * r}a${r},${r} 0 0 1 ${-r},${r}h${-(long - r)}z` });
    group.append(
      s('rect', { class: 'hit', x: 0, y, width, height: rowHeight }),
      s('text', { class: 'name', x: left - 10, y: y + rowHeight / 2 + 4, 'text-anchor': 'end' }, NAME[row.kind]),
      mark,
      s('text', { class: 'value tick', x: left + long + 8, y: y + rowHeight / 2 + 4 }, text),
    );
    const show = (x: number, yy: number) => showTip(x, yy, NAME[row.kind], [{ color: COLOR[row.kind], value: text, what: label }, ...row.more]);
    group.addEventListener('pointermove', (event) => show(event.clientX, event.clientY));
    group.addEventListener('pointerleave', hideTip);
    group.addEventListener('focus', () => { const box = mark.getBoundingClientRect(); show(box.right, box.top); });
    group.addEventListener('blur', hideTip);
    svg.append(group);
  });
  svg.append(s('line', { class: 'axis', x1: left, x2: left, y1: 0, y2: height }));
  host.replaceChildren(svg);
}

// ------------------------------------------------------------------ the live line chart

const KEEP = 60;
let points: LivePoint[] = [];
let cursor = -1; // index of the point under the crosshair, -1 for none

function niceTop(value: number): number {
  const power = 10 ** Math.floor(Math.log10(Math.max(value, 1)));
  return [1, 2, 2.5, 5, 10].map((m) => m * power).find((top) => top >= value) ?? value;
}

function lines(host: HTMLElement) {
  const width = 1040, height = 300, left = 70, right = 18, top = 12, bottom = 30;
  const plotW = width - left - right, plotH = height - top - bottom;
  const peak = niceTop(Math.max(1, ...points.flatMap((point) => point.readings.map((r) => r.down))));
  const x = (i: number) => left + plotW - (points.length - 1 - i) * (plotW / (KEEP - 1));
  const y = (value: number) => top + plotH - (value / peak) * plotH;
  const svg = s('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': 'Bytes a second from server to client over the last 60 seconds, one line per transport. The table below holds the newest values.' });
  for (let i = 0; i <= 4; i += 1) {
    const value = (peak * i) / 4;
    svg.append(s('line', { class: i ? 'grid' : 'axis', x1: left, x2: width - right, y1: y(value), y2: y(value) }));
    svg.append(s('text', { class: 'tick', x: left - 8, y: y(value) + 4, 'text-anchor': 'end' }, i ? bytes(value) : '0'));
  }
  for (const [ago, anchor] of [[60, 'start'], [45, 'middle'], [30, 'middle'], [15, 'middle'], [0, 'end']] as const) {
    svg.append(s('text', { class: 'tick', x: left + plotW * (1 - ago / 60) + (ago === 60 ? 0 : 0), y: height - 8, 'text-anchor': anchor }, ago ? `${ago} s ago` : 'now'));
  }
  if (cursor >= 0 && cursor < points.length) svg.append(s('line', { class: 'cross', x1: x(cursor), x2: x(cursor), y1: top, y2: top + plotH }));
  for (const kind of KINDS) {
    const values = points.map((point) => point.readings.find((r) => r.kind === kind.id)?.down ?? 0);
    if (!values.length) continue;
    svg.append(s('path', { class: 'line', stroke: COLOR[kind.id], d: values.map((value, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(value).toFixed(1)}`).join('') }));
    const at = cursor >= 0 && cursor < points.length ? cursor : values.length - 1;
    svg.append(s('circle', { class: 'dot', fill: COLOR[kind.id], cx: x(at), cy: y(values[at]), r: 5 }));
  }
  const plot = s('rect', { class: 'hit live-plot', x: left, y: top, width: plotW, height: plotH, tabindex: 0, 'aria-label': 'Move the pointer or press the arrow keys to read a second' });
  const read = (index: number, clientX: number, clientY: number) => {
    if (!points.length) return;
    cursor = Math.max(0, Math.min(points.length - 1, index));
    const point = points[cursor];
    const ago = Math.round((points[points.length - 1].at - point.at) / 1000);
    lines(host);
    showTip(clientX, clientY, ago ? `${ago} seconds ago` : 'The last second', [...point.readings].sort((a, b) => b.down - a.down).map((r) => ({ color: COLOR[r.kind], value: `${bytes(r.down)}/s`, what: NAME[r.kind] })));
    (host.querySelector('.live-plot') as SVGElement | null)?.focus({ preventScroll: true });
  };
  plot.addEventListener('pointermove', (event) => {
    const box = plot.getBoundingClientRect();
    const index = Math.round(points.length - 1 - ((box.right - event.clientX) / box.width) * (KEEP - 1));
    read(index, event.clientX, event.clientY);
  });
  plot.addEventListener('pointerleave', () => { cursor = -1; hideTip(); lines(host); });
  plot.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const box = plot.getBoundingClientRect();
    read((cursor < 0 ? points.length - 1 : cursor) + (event.key === 'ArrowLeft' ? -1 : 1), box.left + box.width / 2, box.top + 40);
  });
  plot.addEventListener('blur', () => { if (cursor >= 0) { cursor = -1; hideTip(); lines(host); } });
  svg.append(plot);
  host.replaceChildren(svg);
}

function liveTable() {
  const newest = points[points.length - 1];
  let table = document.getElementById('live-table') as HTMLTableElement | null;
  if (!table) {
    table = h('table', { id: 'live-table' });
    table.append(h('caption', { className: 'sub' }, 'The last second'), h('thead', {}, h('tr', {},
      h('th', { scope: 'col' }, 'Transport'), h('th', { scope: 'col', className: 'num' }, 'Bytes/s down'), h('th', { scope: 'col', className: 'num' }, 'Bytes/s up'),
      h('th', { scope: 'col', className: 'num' }, 'States/s'), h('th', { scope: 'col', className: 'num' }, 'Round trip, median'))), h('tbody'));
    $('live-card').append(h('div', { className: 'scroll' }, table));
  }
  if (!newest) return;
  table.tBodies[0].replaceChildren(...newest.readings.map((r) => h('tr', {},
    h('th', { scope: 'row' }, NAME[r.kind]), h('td', { className: 'num' }, bytes(r.down)), h('td', { className: 'num' }, bytes(r.up)),
    h('td', { className: 'num' }, r.statesPerSecond.toFixed(1)), h('td', { className: 'num' }, `${r.latencyP50.toFixed(1)} ms`))));
}

// ------------------------------------------------------------------ the page

let results: Results;
let shown = 100;
let isLive = false;

function drawStatic() {
  const rows = results.readings.filter((r) => r.bullets === shown);
  const where = `Measured for ${results.secondsPerRun} seconds per transport with ${shown.toLocaleString('en')} bullets.`;
  $('down-sub').textContent = `${where} Mostly the world's state.`;
  $('up-sub').textContent = `${where} Only the player's inputs.`;
  bars($('down-chart'), rows.map((r) => ({ kind: r.kind, value: r.down, more: [{ value: bytes(r.bytesPerState), what: 'per state, all layers above TCP' }, { value: r.statesPerSecond.toFixed(1), what: 'states a second' }] })), 'bytes a second, server to client');
  bars($('up-chart'), rows.map((r) => ({ kind: r.kind, value: r.up, more: [{ value: bytes(r.up / results.tickHz), what: 'per input, all layers above TCP' }] })), 'bytes a second, client to server');
  for (const row of $<HTMLTableElement>('table').tBodies[0].rows) row.classList.toggle('shown', row.dataset.bullets === String(shown));
  $('world-sub').textContent = `${shown.toLocaleString('en')} bullets and one player: this simulation runs in your browser, the same code the servers run. Each state lists every bullet's number and position.`;
  document.body.dataset.shown = String(shown);
}

function findings() {
  const get = (bullets: number, kind: Kind) => results.readings.find((r) => r.bullets === bullets && r.kind === kind)!;
  const counts = [...new Set(results.readings.map((r) => r.bullets))].sort((a, b) => a - b);
  const few = counts[0], many = counts[counts.length - 1];
  const medians = results.readings.map((r) => r.latencyP50);
  const items = [
    `The encoding decides at ${many.toLocaleString('en')} bullets: on the same WebSocket, JSON needs ${times(get(many, 'ws-json').down, get(many, 'ws-proto').down)} times the bytes of protobuf (${bytes(get(many, 'ws-json').bytesPerState)} against ${bytes(get(many, 'ws-proto').bytesPerState)} per state).`,
    `The transport hardly matters once the encoding is the same: at ${many.toLocaleString('en')} bullets gRPC sends ${bytes(get(many, 'grpc').bytesPerState)} per state and WebSocket with protobuf ${bytes(get(many, 'ws-proto').bytesPerState)}.`,
    `Overhead shows when states are small: at ${few} bullets REST needs ${times(get(few, 'rest-json').down, get(few, 'ws-json').down)} times the bytes of a WebSocket with the same JSON on the way down, and ${times(get(few, 'rest-json').up, get(few, 'ws-json').up)} times on the way up, because every request and every answer carries HTTP headers.`,
    `The round trip from input to a state that includes it has a median of ${Math.min(...medians).toFixed(1)} to ${Math.max(...medians).toFixed(1)} ms in all 12 runs. On one machine the ${results.tickHz} ticks a second set that time, not the transport; a real network was not measured.`,
  ];
  $('found').replaceChildren(...items.map((text) => h('li', {}, text)));
}

function table() {
  $('table-sub').textContent = `${results.where}. ${new Date(results.measuredAt).toISOString().slice(0, 10)}, ${results.secondsPerRun} seconds per run. A relay between client and server counted the bytes of the TCP streams.`;
  $<HTMLTableElement>('table').tBodies[0].replaceChildren(...results.readings.map((r) => {
    const row = h('tr', {},
      h('td', { className: 'num' }, r.bullets.toLocaleString('en')), h('th', { scope: 'row' }, NAME[r.kind]),
      h('td', { className: 'num' }, bytes(r.down)), h('td', { className: 'num' }, bytes(r.up)), h('td', { className: 'num' }, bytes(r.bytesPerState)),
      h('td', { className: 'num' }, r.statesPerSecond.toFixed(1)), h('td', { className: 'num' }, `${r.latencyP50.toFixed(1)} ms`), h('td', { className: 'num' }, `${r.latencyP95.toFixed(1)} ms`));
    row.dataset.bullets = String(r.bullets);
    return row;
  }));
}

// The world on the canvas: the same simulation the servers run, stepped in the tab.
let world = new World(shown);
function drawWorld() {
  const canvas = $<HTMLCanvasElement>('world');
  const ink = canvas.getContext('2d')!;
  const state = world.step();
  ink.clearRect(0, 0, WIDTH, HEIGHT);
  ink.fillStyle = '#e76624';
  const size = state.bullets.length > 300 ? 3 : 5;
  for (const bullet of state.bullets) ink.fillRect(bullet.x - size / 2, bullet.y - size / 2, size, size);
  ink.fillStyle = '#efefef';
  ink.beginPath();
  ink.arc(state.px, state.py, 9, 0, Math.PI * 2);
  ink.fill();
}

async function choose(count: number) {
  shown = count;
  world = new World(count);
  drawStatic();
  if (!isLive) return;
  $('live-chart').style.opacity = '0.4'; // hold the old picture until the new numbers arrive
  points = [];
  cursor = -1;
  document.body.dataset.points = '0';
  await fetch(`live/bullets?count=${count}`, { method: 'POST' });
}

async function main() {
  results = await (await fetch('results.json')).json();
  const counts = [...new Set(results.readings.map((r) => r.bullets))].sort((a, b) => a - b);
  $('legend').replaceChildren(...KINDS.map((kind) => {
    const key = h('span', { className: 'key' });
    key.style.background = COLOR[kind.id];
    return h('li', {}, key, `${kind.name}: ${kind.how}`);
  }));
  try {
    const info = await (await fetch('live/info', { cache: 'no-store' })).json();
    isLive = info.live === true;
    if (isLive) shown = info.bullets;
  } catch {
    isLive = false;
  }
  $('bullet-choices').replaceChildren(...counts.map((count) => {
    const input = h('input', { type: 'radio', name: 'bullets', value: String(count), checked: count === shown });
    input.addEventListener('change', () => choose(count));
    return h('label', {}, input, count.toLocaleString('en'));
  }));
  table();
  findings();
  world = new World(shown);
  drawStatic();
  setInterval(drawWorld, TICK_MS);
  document.body.dataset.mode = isLive ? 'live' : 'recorded';
  $('mode').textContent = isLive
    ? 'Live: the four transports are running on this machine right now. The first chart moves; the bars below are the recorded benchmark.'
    : `Recorded: these numbers were measured on ${new Date(results.measuredAt).toISOString().slice(0, 10)} when this page was built. Start the project yourself to watch all four live.`;
  if (isLive) {
    $('live-card').hidden = false;
    lines($('live-chart'));
    liveTable();
    new EventSource('live/events').addEventListener('message', (event) => {
      const point = JSON.parse(event.data) as LivePoint & { bullets: number };
      if (point.bullets !== shown) return;
      points.push(point);
      if (points.length > KEEP) points.shift();
      if (cursor >= 0) cursor = Math.max(0, cursor - (points.length === KEEP ? 1 : 0));
      $('live-chart').style.opacity = '1';
      if (cursor < 0) lines($('live-chart'));
      liveTable();
      document.body.dataset.points = String(points.length);
    });
  }
  document.body.dataset.ready = 'true';
}

if (typeof document !== 'undefined') main();
