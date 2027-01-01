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

/* ---------- Rolling numbers ---------- */

// Every number on the dial and the cards glides to its new value on a spring, and each digit
// is a wheel of 0-9 that rolls up or down, like a car's meter. The needle and arc follow the
// big number. The owner chose this look from samples (December 2026), as in Speedometer.
// The four cards (Download, Upload, Ping, Jitter) count through the numbers as plain text instead
// (plain), and while a speed is measured they go on the way it was going until the next reading
// comes, as Speedometer's number does: the owner chose this for the cards (sample B2, January 2027).
// The dial keeps its wheels.
const SPRING = { number: 6, wheel: 8 };  // higher follows faster; both settle without overshoot
const PLACES = [3, 2, 1, 0, -1, -2];     // thousands down to hundredths
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const active = new Set();
let frame = 0, lastFrame = 0;

function wake(r) {
  active.add(r);
  if (!frame) { lastFrame = performance.now(); frame = requestAnimationFrame(step); }
}
function step(now) {
  frame = 0;
  let left = Math.min(1, (now - lastFrame) / 1000);  // a hidden tab pauses frames; do not jump far
  let t = now - left * 1000;
  lastFrame = now;
  while (left > 0) { const dt = Math.min(0.016, left); t += dt * 1000; for (const r of active) r.tick(dt, t); left -= dt; }
  for (const r of active) if (!r.draw()) active.delete(r);
  if (active.size) frame = requestAnimationFrame(step);
}

// fmt(value) gives [text, unit]. The unit goes into the element after el (null leaves it); a new
// unit (Mbps to Gbps) shows at once, without rolling. onDraw(x) gets every shown value. plain: the
// number counts as text, without wheels.
function roller(el, fmt, onDraw, plain = false) {
  const make = (cls, text) => { const s = document.createElement('span'); if (cls) s.className = cls; if (text) s.textContent = text; return s; };
  const box = make(plain ? 'count' : 'wheels'), dash = make('dash', '–'), sr = make('sr'), point = make('point', '.');
  box.setAttribute('aria-hidden', 'true');
  const cols = new Map();
  for (const k of plain ? [] : PLACES) {
    if (k === -1) box.append(point);
    const c = make('wheel'), strip = make('strip');
    for (let i = 0; i <= 10; i++) { const s = make('', String(i % 10)); s.style.top = i + 'em'; strip.append(s); }  // 9 rolls on into 0
    c.append(strip); box.append(c);
    cols.set(k, { el: c, strip, digit: 0, goal: 0, pos: 0, vel: 0, drawn: -1 });
  }
  el.textContent = '';
  el.append(box, dash, sr);
  if (!plain) fitDigits(el);
  const unitEl = el.nextElementSibling;
  let target = 0, x = 0, vel = 0, unit = null, shown = null;
  // the trend: how fast the value changes (per ms), when it was last set, and the time between readings
  let rate = 0, readAt = 0, every = 0;
  const goal = t => rate ? Math.max(0, target + rate * Math.min(every, Math.max(0, t - readAt))) : target;

  function show(text, snap) {
    if (text === shown && !snap) return;
    if (plain) { shown = text; box.textContent = text; return; }
    const dec = (text.split('.')[1] || '').length, n = Math.round(parseFloat(text) * 10 ** dec);
    const up = shown === null || parseFloat(text) >= parseFloat(shown);
    shown = text;
    point.hidden = dec === 0;
    for (const [k, c] of cols) {
      const visible = k < 0 ? -k <= dec : k === 0 || n >= 10 ** (k + dec);
      const d = Math.floor(n / 10 ** (k + dec)) % 10;
      c.el.hidden = !visible;
      if (snap || !visible) { c.digit = c.goal = c.pos = d; c.vel = 0; continue; }
      if (d === c.digit) continue;
      c.goal += up ? (d - c.digit + 10) % 10 : -((c.digit - d + 10) % 10);
      c.digit = d;
    }
  }
  function draw(snap) {
    let [text, u] = fmt(Math.max(0, x));
    if (unit && u && u !== unit) text = fmt(target)[0];  // never show a number under the wrong unit
    show(text, snap);
    onDraw?.(x);
    const now = performance.now(), end = goal(now);
    let busy = Math.abs(end - x) > end * 1e-4 + 1e-3 || Math.abs(vel) > 1e-3 || (rate !== 0 && now - readAt < every);
    for (const c of cols.values()) {
      if (Math.abs(c.goal - c.pos) < 0.001 && Math.abs(c.vel) < 0.01) { c.pos = c.goal; c.vel = 0; } else busy = true;
      const off = ((c.pos % 10) + 10) % 10;
      if (Math.abs(off - c.drawn) > 0.001) { c.strip.style.transform = `translateY(${-off}em)`; c.drawn = off; }
    }
    if (!busy) { x = end; vel = 0; }
    return busy;
  }
  const r = {
    tick(dt, t) {
      const w = SPRING.number, ww = SPRING.wheel ** 2, w2 = 2 * SPRING.wheel;
      vel += (w * w * (goal(t) - x) - 2 * w * vel) * dt;
      x += vel * dt;
      for (const c of cols.values()) { c.vel += (ww * (c.goal - c.pos) - w2 * c.vel) * dt; c.pos += c.vel * dt; }
    },
    draw: () => draw(false),
    // A value to glide to, or null for a dash. snap shows it at once. moving: one of a stream of
    // readings while a speed is measured, so the number follows their trend.
    set(value, snap = false, moving = false) {
      el.classList.toggle('blank', value === null);
      if (value === null) value = 0, snap = true;
      const now = performance.now(), gap = now - readAt;
      if (moving && !snap && target > 0 && gap > 30 && gap < 2000) { rate = 0.6 * (value - target) / gap + 0.4 * rate; every = Math.min(1000, gap); }
      else rate = 0;
      readAt = now;
      const [text, u] = fmt(value);
      if (u && u !== unit) { if (unit) snap = true; unit = u; if (unitEl) unitEl.textContent = u; }
      target = value;
      el.dataset.value = el.classList.contains('blank') ? '–' : text;
      sr.textContent = el.classList.contains('blank') ? '' : text;
      if (snap || calm.matches) { x = value; vel = 0; draw(true); return; }
      wake(r);
    },
  };
  return r;
}

// Each wheel is as wide as the widest digit in the phone's own font (an iPhone's is wider).
function fitDigits(el) {
  const cs = getComputedStyle(el), probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font-size:100px;letter-spacing:0;font-variant-numeric:tabular-nums';
  probe.style.fontFamily = cs.fontFamily; probe.style.fontWeight = cs.fontWeight;
  document.body.append(probe);
  let widest = 0;
  for (let d = 0; d <= 9; d++) { probe.textContent = d; widest = Math.max(widest, probe.getBoundingClientRect().width); }
  probe.remove();
  if (widest > 0) el.style.setProperty('--digit', (widest / 100 + 0.02).toFixed(3) + 'em');
}

/* ---------- Screen ---------- */

const ARC = 377; // length of the gauge's arc
const format = v => v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
// From 1000 up the speed is shown in the next unit: 950 Mbps, then 1.20 Gbps.
const scaled = (v, unit) => v >= 999.5 ? [format(v / 1000), 'G' + unit] : [format(v), 'M' + unit];
const asSpeed = v => scaled(v, 'bps'), asMs = v => [v.toFixed(0), null];

// The dial is logarithmic, so both slow and fast lines move it visibly.
function dial(value) {
  const part = Math.min(1, Math.log10(1 + Math.max(0, value)) / 3);
  $('arc').style.strokeDashoffset = ARC * (1 - part);
  $('needle').style.transform = `rotate(${part * 180 - 90}deg)`;
}

const nums = {
  live: roller($('live'), asSpeed, dial),
  down: roller($('down'), asSpeed, null, true), up: roller($('up'), asSpeed, null, true),
  ping: roller($('ping'), asMs, null, true), jitter: roller($('jitter'), asMs, null, true),
};
// Shows a speed in a card (down or up); snap skips the rolling, moving follows the readings' trend.
const showSpeed = (id, mbps, snap, moving) => nums[id].set(mbps, snap, moving);

function gauge(value, label, snap) {
  nums.live.set(value, snap);
  $('phase').textContent = label;
}

// What each use needs. "good" gives ✓, "fair" gives ! (works, with limits), less gives ✗.
// down and up are the lowest Mbps, ping and jitter the highest ms.
// Teams, remote desktop, Netflix, YouTube and Zoom numbers follow their help pages; the rest are guides.
// They are explained in help.html of the home page: change both together.
const USES = [
  { name: 'HD video', apps: 'YouTube, Netflix', good: { down: 5 }, fair: { down: 3 }, ok: r => screens(r.down / 5) },
  { name: '4K video', apps: 'TV, OTT apps', good: { down: 20 }, fair: { down: 15 }, ok: r => screens(r.down / 20) },
  { name: 'Video calls', apps: 'WhatsApp, Zoom, Google Meet', good: { down: 3, up: 3, ping: 150 }, fair: { down: 1.2, up: 1.2, ping: 300 }, ok: () => 'Clear HD video' },
  { name: 'Microsoft Teams', apps: 'office meetings', good: { down: 4, up: 2.5, ping: 150, jitter: 30 }, fair: { down: 1.5, up: 1.5, ping: 300, jitter: 50 }, ok: () => 'HD video and screen sharing' },
  { name: 'Office VPN', apps: 'remote desktop', good: { down: 5, up: 1, ping: 150 }, fair: { down: 1.5, up: 0.5, ping: 200 }, ok: () => 'Smooth work from home' },
  { name: 'Online gaming', apps: 'BGMI, Valorant', good: { down: 10, ping: 60, jitter: 30 }, fair: { down: 5, ping: 100, jitter: 50 }, ok: () => 'Quick response' },
  { name: 'Sending big files', apps: 'Drive, email', good: { up: 10 }, fair: { up: 5 }, ok: r => `1 GB in about ${duration(8000 / r.up)}` },
];
const screens = n => n >= 10 ? '10+ screens at once' : n >= 2 ? `${Math.floor(n)} screens at once` : '1 screen at a time';
const duration = s => s < 60 ? `${Math.max(1, Math.round(s))} sec` : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} hours`;

const LOWER_IS_BETTER = { ping: 'Ping', jitter: 'Jitter' };
const misses = (r, limits) => Object.keys(limits).filter(k => k in LOWER_IS_BETTER ? r[k] >= limits[k] : r[k] < limits[k]);
function reason(r, limits) {
  return misses(r, limits).map(k => k in LOWER_IS_BETTER
    ? `${LOWER_IS_BETTER[k]} is ${Math.round(r[k])} ms, best under ${limits[k]} ms`
    : `${k === 'up' ? 'Upload' : 'Download'} is ${format(r[k])} Mbps, best ${limits[k]} or more`)[0];
}

// The headline for each download speed: lowest Mbps, words, colour class, icon.
// The icons are from Lucide (lucide.dev, ISC licence).
const RESULTS = [
  [100, 'Super fast', 'good', 'M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09zM12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2zM9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5'],
  [25, 'Fast', 'good', 'M7 10v12M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z'],
  [5, 'Okay for everyday use', 'fair', 'M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01'],
  [0, 'Slow', 'bad', 'M12 10l2 4v3a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-3a8 8 0 1 0-16 0v3a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-3l2-4h4ZM4.82 7.9 8 10M15.18 7.9 12 10M16.93 10H20a2 2 0 0 1 0 4H2'],
];

function verdict(r) {
  const [, title, level, icon] = RESULTS.find(([from]) => r.down >= from);
  $('verdictTitle').textContent = title;
  $('verdictIcon').setAttribute('class', level);
  $('verdictIcon').firstElementChild.setAttribute('d', icon);
  $('checks').textContent = '';
  const add = (parent, tag, cls, text) => { const el = document.createElement(tag); el.className = cls; el.textContent = text; parent.append(el); return el; };
  for (const use of USES) {
    const level = !misses(r, use.good).length ? 'good' : !misses(r, use.fair).length ? 'fair' : 'bad';
    const item = add($('checks'), 'li', level, '');
    add(item, 'span', 'mark', { good: '✓', fair: '!', bad: '✗' }[level]);
    const name = add(item, 'span', 'use', use.name + ' ');
    add(name, 'small', '', use.apps);
    add(item, 'span', 'why', level === 'good' ? use.ok(r) : reason(r, use.good));
    add(item, 'span', 'level', { good: 'Good', fair: 'Fair', bad: 'Not enough' }[level]);
  }
  $('downMB').textContent = scaled(r.down / 8, 'B').join(' ');
  $('upMB').textContent = scaled(r.up / 8, 'B').join(' ');
  $('movie').textContent = duration(8000 / r.down);
  $('verdict').hidden = false;
}

const history_ = () => { try { return JSON.parse(localStorage.getItem('speedHistory')) || []; } catch { return []; } };
// The table's headings say Mbps, so only a Gbps speed carries its unit.
const inTable = mbps => { const [number, unit] = scaled(mbps, 'bps'); return unit === 'Mbps' ? number : `${number} ${unit}`; };
function showHistory(list = history_()) {
  $('history').hidden = !list.length;
  $('rows').textContent = '';
  for (const r of list) {
    const row = document.createElement('tr');
    const when = new Date(r.time).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
    for (const text of [when, inTable(r.down), inTable(r.up), r.ping.toFixed(0) + ' ms']) {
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
  for (const id of ['ping', 'jitter', 'down', 'up']) nums[id].set(null); // a dash, and back to Mbps
  const progress = p => { $('progress').style.width = Math.min(100, p * 100) + '%'; };
  const card = name => { for (const c of document.querySelectorAll('.metric')) c.classList.toggle('active', c.dataset.part === name); };
  try {
    card('ping'); gauge(0, 'Checking ping…'); progress(0);
    const provider = findProvider(signal); // runs alongside the test
    const delay = await ping(signal);
    nums.ping.set(delay.ping);
    nums.jitter.set(delay.jitter);

    card('down');
    const down = await measure(download, LIMITS.downBytes, signal, (v, p) => { gauge(v, 'Downloading…'); showSpeed('down', v, false, true); progress(p / 2); });
    showSpeed('down', down);

    card('up');
    const up = await measure(uploader(), LIMITS.upBytes, signal, (v, p) => { gauge(v, 'Uploading…'); showSpeed('up', v, false, true); progress(0.5 + p / 2); });
    showSpeed('up', up);

    const result = { time: Date.now(), down, up, ...delay, provider: await provider };
    progress(1);
    gauge(down, 'Download speed');
    try { verdict(result); } catch { throw new Error('display'); }
    remember(result);
    $('message').textContent = `Test used about ${Math.round(used / 1e6)} MB of data.`;
    $('start').textContent = 'Test again';
  } catch (e) {
    progress(0);
    gauge(0, 'Ready');
    $('message').textContent = e.name === 'AbortError' ? 'Test stopped.'
      // The browser can pair an older saved page with a newer speed.js, or the reverse.
      : e.message === 'display' ? 'The test worked, but this page is an older saved copy. Reload the page and test again.'
      : 'The test could not reach the speed server. Check your internet, turn off any ad blocker or VPN for this page, and try again in a minute.';
    $('start').textContent = 'Start';
  } finally {
    card('');
    running = null;
  }
}

for (const id of ['ping', 'jitter', 'down', 'up']) nums[id].set(null);
$('start').onclick = runTest;
$('clear').onclick = () => { try { localStorage.removeItem('speedHistory'); } catch {} showHistory([]); };
gauge(0, 'Ready', true);
showHistory();
