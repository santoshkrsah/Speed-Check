// Internet speed test against Cloudflare's public speed servers.
'use strict';

const SERVER = 'https://speed.cloudflare.com';
// How long each part runs, how much data it may use at most, and the warm-up
// time that is left out of the result (a connection starts slowly).
const LIMITS = { seconds: 8, warmup: 1.5, downBytes: 150e6, upBytes: 50e6, pings: 15 };
const STREAMS = 4;

const $ = id => document.getElementById(id);
let running = null; // AbortController of the test in progress
let used = 0;       // bytes moved by the current test

/* ---------- Measuring ---------- */

async function ping(signal) {
  const times = [];
  for (let i = 0; i <= LIMITS.pings; i++) {
    const url = `${SERVER}/__down?bytes=0&n=${Math.random()}`;
    const start = performance.now();
    const response = await fetch(url, { signal, cache: 'no-store' });
    if (!response.ok) throw new Error('Server answered ' + response.status);
    await response.arrayBuffer();
    let time = performance.now() - start;
    // The browser's own timing leaves out connection set-up, so prefer it.
    const entry = performance.getEntriesByName(url)[0];
    if (entry && entry.requestStart) time = entry.responseStart - entry.requestStart;
    if (i) times.push(time); // the first one opens the connection
  }
  const sorted = [...times].sort((a, b) => a - b);
  const jitter = times.slice(1).reduce((sum, t, i) => sum + Math.abs(t - times[i]), 0) / (times.length - 1 || 1);
  return { ping: sorted[Math.floor(sorted.length / 2)], jitter };
}

const mbps = (bytes, ms) => ms > 0 ? bytes * 8 / ms / 1000 : 0;

// Runs several transfers side by side until the time or data limit, and returns
// the speed in Mbps. transfer(signal, add) moves data and reports it with add().
async function measure(transfer, cap, signal, onSpeed) {
  const stop = new AbortController();
  const abort = () => stop.abort();
  signal.addEventListener('abort', abort);
  const start = performance.now();
  let bytes = 0, mark = null, last = start, failure = null;
  const add = n => {
    bytes += n;
    used += n;
    last = performance.now();
    if (!mark && (last - start >= LIMITS.warmup * 1000 || bytes >= cap * 0.2)) mark = { time: last, bytes };
    if (bytes >= cap) stop.abort();
  };
  const speed = () => mark && last - mark.time > 300 ? mbps(bytes - mark.bytes, last - mark.time) : mbps(bytes, last - start);
  const timer = setTimeout(abort, LIMITS.seconds * 1000);
  const ticker = setInterval(() => onSpeed(speed(), (performance.now() - start) / (LIMITS.seconds * 1000)), 150);
  const worker = async () => {
    while (!stop.signal.aborted) {
      try { await transfer(stop.signal, add); }
      catch (e) { if (!stop.signal.aborted) { failure = e; return; } }
    }
  };
  try {
    await Promise.all(Array.from({ length: STREAMS }, worker));
  } finally {
    clearTimeout(timer);
    clearInterval(ticker);
    signal.removeEventListener('abort', abort);
  }
  if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
  if (!bytes) throw failure || new Error('No data was transferred');
  return speed();
}

async function download(signal, add) {
  const response = await fetch(`${SERVER}/__down?bytes=25000000&n=${Math.random()}`, { signal, cache: 'no-store' });
  if (!response.ok) throw new Error('Server answered ' + response.status);
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    add(value.length);
  }
}

// Uploads are counted when the server has taken them. The piece size follows the
// line's speed, so that each one takes well under a second.
function uploader() {
  let size = 100e3;
  const data = new Uint8Array(8e6);
  return async (signal, add) => {
    const piece = size, start = performance.now();
    const response = await fetch(`${SERVER}/__up`, { method: 'POST', body: new Blob([data.subarray(0, piece)], { type: 'text/plain' }), signal });
    if (!response.ok) throw new Error('Server answered ' + response.status);
    await response.arrayBuffer();
    add(piece);
    const took = (performance.now() - start) / 1000;
    size = Math.round(Math.min(data.length, Math.max(50e3, piece * 0.6 / took)));
  };
}

/* ---------- Screen ---------- */

const ARC = 377; // length of the gauge's arc
const format = v => v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);

// The dial is logarithmic, so both slow and fast lines move it visibly.
function gauge(value, label) {
  const part = Math.min(1, Math.log10(1 + value) / 3);
  $('arc').style.strokeDashoffset = ARC * (1 - part);
  $('needle').style.transform = `rotate(${part * 180 - 90}deg)`;
  $('live').textContent = format(value);
  $('phase').textContent = label;
}

// The limits below are explained in help.html of the home page: change both together.
function verdict(r) {
  const checks = [
    ['HD video (YouTube, Netflix)', r.down >= 5],
    ['4K video', r.down >= 25],
    ['Video calls', r.down >= 3 && r.up >= 3 && r.ping < 150],
    ['Online gaming', r.down >= 10 && r.ping < 60 && r.jitter < 30],
    ['Sending big files', r.up >= 10],
  ];
  const title = r.down >= 100 ? 'Very fast 🚀' : r.down >= 25 ? 'Fast 👍' : r.down >= 5 ? 'Okay for everyday use 🙂' : 'Slow 🐢';
  $('verdictTitle').textContent = title;
  $('checks').textContent = '';
  for (const [name, ok] of checks) {
    const item = document.createElement('li');
    item.className = ok ? 'yes' : 'no';
    item.textContent = `${ok ? '✓' : '✗'} ${name}`;
    $('checks').append(item);
  }
  $('perSecond').textContent = `At this speed you can download about ${format(r.down / 8)} MB and upload about ${format(r.up / 8)} MB every second.`;
  $('verdict').hidden = false;
}

const history_ = () => { try { return JSON.parse(localStorage.getItem('speedHistory')) || []; } catch { return []; } };
function showHistory(list = history_()) {
  $('history').hidden = !list.length;
  $('rows').textContent = '';
  for (const r of list) {
    const row = document.createElement('tr');
    const when = new Date(r.time).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
    for (const text of [when, format(r.down), format(r.up), r.ping.toFixed(0) + ' ms']) {
      const cell = document.createElement('td');
      cell.textContent = text;
      row.append(cell);
    }
    if (r.provider) {
      const small = document.createElement('small');
      small.textContent = r.provider;
      row.firstChild.append(small);
    }
    $('rows').append(row);
  }
}
function remember(result) {
  const list = [result, ...history_()].slice(0, 5);
  try { localStorage.setItem('speedHistory', JSON.stringify(list)); } catch {}
  showHistory(list);
}

/* ---------- Internet provider ---------- */

// Everyday names for the registered company names of Indian providers.
const PROVIDERS = [
  [/\bjio\b/i, 'Jio'], [/bharti|airtel/i, 'Airtel'], [/vodafone|idea/i, 'Vi'], [/\bbsnl\b|bharat sanchar|national internet backbone/i, 'BSNL'],
  [/mahanagar telephone/i, 'MTNL'], [/atria convergence/i, 'ACT Fibernet'], [/hathway/i, 'Hathway'], [/tata (play|sky)/i, 'Tata Play Fiber'], [/excitel/i, 'Excitel'],
];

// Asks the speed server which provider this connection comes from. The test
// works without it, so any failure just leaves the card hidden.
async function findProvider(signal) {
  try {
    const response = await fetch(SERVER + '/meta', { signal, cache: 'no-store' });
    if (!response.ok) return '';
    const meta = await response.json();
    const company = String(meta.asOrganization || '');
    const name = PROVIDERS.find(([pattern]) => pattern.test(company))?.[1] || company;
    $('provider').textContent = name || 'Unknown';
    ip = String(meta.clientIp || '');
    hideIp();
    $('network').hidden = !name && !ip;
    return name;
  } catch { return ''; }
}

// The IP address stays hidden until asked for, so a shared screenshot does not reveal it.
let ip = '';
function hideIp() {
  $('ip').textContent = 'Hidden';
  $('showIp').textContent = 'Show IP';
  $('showIp').hidden = !ip;
}
$('showIp').onclick = () => {
  if ($('showIp').textContent !== 'Show IP') return hideIp();
  $('ip').textContent = ip;
  $('showIp').textContent = 'Hide IP';
};

async function runTest() {
  if (running) return running.abort();
  running = new AbortController();
  const { signal } = running;
  used = 0;
  $('start').textContent = 'Stop';
  $('message').textContent = '';
  $('verdict').hidden = true;
  $('network').hidden = true;
  for (const id of ['ping', 'jitter', 'down', 'up']) $(id).textContent = '–';
  const progress = p => { $('progress').style.width = Math.min(100, p * 100) + '%'; };
  const card = name => { for (const c of document.querySelectorAll('.metric')) c.classList.toggle('active', c.dataset.part === name); };
  try {
    card('ping'); gauge(0, 'Checking ping…'); progress(0);
    const provider = findProvider(signal); // runs alongside the test
    const delay = await ping(signal);
    $('ping').textContent = delay.ping.toFixed(0);
    $('jitter').textContent = delay.jitter.toFixed(0);

    card('down');
    const down = await measure(download, LIMITS.downBytes, signal, (v, p) => { gauge(v, 'Downloading…'); $('down').textContent = format(v); progress(p / 2); });
    $('down').textContent = format(down);

    card('up');
    const up = await measure(uploader(), LIMITS.upBytes, signal, (v, p) => { gauge(v, 'Uploading…'); $('up').textContent = format(v); progress(0.5 + p / 2); });
    $('up').textContent = format(up);

    const result = { time: Date.now(), down, up, ...delay, provider: await provider };
    progress(1);
    gauge(down, 'Download speed');
    verdict(result);
    remember(result);
    $('message').textContent = `Test used about ${Math.round(used / 1e6)} MB of data.`;
    $('start').textContent = 'Test again';
  } catch (e) {
    progress(0);
    gauge(0, 'Ready');
    $('message').textContent = e.name === 'AbortError' ? 'Test stopped.'
      : 'The test could not reach the speed server. Check your internet, turn off any ad blocker or VPN for this page, and try again in a minute.';
    $('start').textContent = 'Start';
  } finally {
    card('');
    running = null;
  }
}

$('start').onclick = runTest;
$('clear').onclick = () => { try { localStorage.removeItem('speedHistory'); } catch {} showHistory([]); };
gauge(0, 'Ready');
showHistory();
