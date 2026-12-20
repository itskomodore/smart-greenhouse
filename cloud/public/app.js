const $ = (id) => document.getElementById(id);
let edge,
  node,
  metric = 'soil_pct',
  revision = 0,
  timer;
const fields = {
  soil_pct: ['Soil moisture', '%'],
  t: ['Temperature', '°C'],
  rh: ['Humidity', '%'],
  light_pct: ['Light', '%'],
};
const fmt = (t) =>
  new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const value = (n) => (n == null ? '—' : Number(n.toFixed(1)).toString());
function element(tag, text, cls = '') {
  const el = document.createElement(tag);
  el.textContent = text;
  el.className = cls;
  return el;
}
function button(text, active, fn) {
  const el = element('button', text);
  el.setAttribute('aria-pressed', active);
  el.onclick = fn;
  return el;
}
async function api(route, body) {
  const response = await fetch('/api/' + route, {
    ...(body && {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (response.status === 401) throw new Error('unauthorized');
  if (!response.ok) throw new Error('Server unavailable');
  return response.json();
}
function login() {
  clearTimeout(timer);
  revision++;
  $('shell').hidden = true;
  $('login').hidden = false;
  $('key').focus();
}
$('login').onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api('login', { key: $('key').value });
    $('key').value = $('failure').textContent = '';
    refresh();
  } catch {
    $('failure').textContent = 'Could not sign in. Check the viewer key and connection.';
  }
};
$('logout').onclick = async () => {
  try {
    await api('logout', {});
    login();
  } catch {
    showError('Sign out failed. Please retry.');
  }
};
function showError(text) {
  $('error').hidden = false;
  $('error').textContent = text;
}
function plot(rows, now, runs) {
  $('markers').textContent =
    '● Shared pump sessions · ' +
    runs.reduce((total, r) => total + r.n, 0) +
    (runs.length ? ' · Latest interval ' + fmt(runs.at(-1).ts) : '');
  const [label, unit] = fields[metric];
  $('metric').textContent = label + ' trend';
  const points = rows.filter((r) => r[metric] != null);
  if (!points.length && !runs.length) {
    $('plot').textContent = 'No samples in this period.';
    return;
  }
  if (!points.length) $('markers').textContent += ' · No samples in this period.';
  const w = Math.max(300, $('plot').clientWidth),
    right = w - 18;
  const span = Number($('hours').value) * 3600000;
  const lo = metric === 't' && points.length ? Math.floor(Math.min(...points.map((r) => r.t))) - 1 : 0;
  const hi = metric === 't' && points.length ? Math.ceil(Math.max(...points.map((r) => r.t))) + 1 : 100;
  const x = (ts) => 45 + (right - 45) * (1 - (now - Date.parse(ts)) / span);
  const y = (v) => 200 - (180 * (v - lo)) / (hi - lo);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  function mark(tag, attrs, text) {
    const el = document.createElementNS(svg.namespaceURI, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    if (text) el.textContent = text;
    svg.append(el);
    return el;
  }
  svg.setAttribute('viewBox', '0 0 ' + w + ' 238');
  svg.setAttribute('aria-label', label + ' over time, ' + points.length + ' intervals');
  for (let i = 0; i <= 4; i++) {
    mark('line', { x1: 45, x2: right, y1: 20 + i * 45, y2: 20 + i * 45, stroke: '#e3e9dd' });
    mark(
      'text',
      { x: 0, y: 24 + i * 45, fill: '#61736d', 'font-size': 11 },
      value(hi - ((hi - lo) * i) / 4) + unit,
    );
  }
  for (const run of runs) {
    const cx = x(run.ts);
    mark('line', { x1: cx, x2: cx, y1: 20, y2: 200, stroke: '#397fa4', 'stroke-dasharray': '4 3' });
    const dot = mark('circle', { cx, cy: 20, r: 4, fill: '#397fa4' });
    const title = document.createElementNS(svg.namespaceURI, 'title');
    title.textContent = fmt(run.ts) + ' · ' + run.n + ' sessions';
    dot.append(title);
  }
  let path = '',
    prev;
  for (const r of rows) {
    if (r[metric] == null) {
      prev = null;
      continue;
    }
    const cx = x(r.ts),
      cy = y(r[metric]);
    path +=
      (prev && Date.parse(r.ts) - Date.parse(prev) < Math.max(900000, span / 80) ? 'L' : 'M') + cx + ' ' + cy;
    prev = r.ts;
    const dot = mark('circle', { cx, cy, r: points.length < 50 ? 3 : 1.8, fill: '#378260' });
    const title = document.createElementNS(svg.namespaceURI, 'title');
    title.textContent = fmt(r.ts) + ' · ' + value(r[metric]) + unit;
    dot.append(title);
  }
  mark('path', { d: path, fill: 'none', stroke: '#378260', 'stroke-width': 2, 'pointer-events': 'none' });
  for (const i of [0, 1])
    mark(
      'text',
      { x: i ? right : 45, y: 228, fill: '#61736d', 'text-anchor': i ? 'end' : 'start' },
      fmt(now - span * (1 - i)),
    );
  $('plot').replaceChildren(svg);
}
function render(site, now, detail) {
  const s = site.status,
    offline = now - Date.parse(site.last_sync) > 60000;
  $('sync').textContent =
    (offline ? 'Offline · last known data' : 'Connected') + ' · Last sync ' + fmt(site.last_sync);
  $('health').replaceChildren(
    ...[
      'Pump  ·  ' + s.pump.toUpperCase(),
      'Automatic  ·  ' + (s.auto ? 'On' : 'Off'),
      'Soil thresholds  ·  ' + s.low + '–' + s.high + '%',
      'Edge DB  ·  ' + (s.db ? 'Online' : 'Unavailable'),
    ].map((t) => element('b', t)),
  );
  const sample = site.nodes.find((n) => n.node_id === node);
  $('node').replaceChildren(
    ...site.nodes.map((n) => new Option(n.node_id, n.node_id, false, n.node_id === node)),
  );
  $('node').hidden = !sample;
  const stale = sample && now - Date.parse(sample.ts) > s.stale_s * 1000;
  $('sample').textContent = sample
    ? (stale ? 'Stale · ' : 'Measured ') + fmt(sample.ts)
    : 'Waiting for the first sensor report.';
  $('sample').className = stale ? 'warn' : '';
  const metrics = Object.entries(fields).map(([id, [label, unit]]) => {
    const btn = button(label, metric === id, () => {
      metric = id;
      render(site, now, detail);
    });
    const number = element('strong', value(sample?.[id]));
    if (sample?.[id] != null) number.append(element('small', ' ' + unit));
    btn.append(number);
    return btn;
  });
  $('metrics').replaceChildren(...metrics);
  plot(detail.readings, detail.end, detail.runs);
  function list(id, rows, empty) {
    $(id).replaceChildren(
      ...rows.map(([name, sub, result]) => {
        const row = element('div', '', 'entry');
        const info = element('div', name);
        info.append(element('small', sub));
        row.append(info, element('b', result));
        return row;
      }),
    );
    if (!rows.length) $(id).append(element('p', empty));
  }
  list(
    'runs',
    detail.watering.map((r) => [fmt(r.ts_start) + ' · ' + r.trigger_type, r.reason, r.result]),
    'No irrigation sessions received.',
  );
  list(
    'log',
    detail.alerts.map((a) => [a.message, fmt(a.since), a.cleared_at ? 'Cleared' : a.severity]),
    'No alert history yet.',
  );
  list(
    'alarms',
    s.alarms.map((a) => [a.message, fmt(a.since), a.severity]),
    'No active alerts reported.',
  );
}
let page = 'overview',
  cache;
const pages = { overview: 'Greenhouses', analytics: 'Analytics', system: 'System health' };
function navigate(next, id) {
  page = next;
  edge = id;
  node = null;
  cache = null;
  $('cards').replaceChildren();
  $('totals').replaceChildren();
  $('sync').textContent = $('scope').textContent = '';
  $('period').hidden = next !== 'analytics';
  $('view').hidden = $('fleet').hidden = $('sync').hidden = true;
  $('name').textContent = pages[next] ?? id;
  window.scrollTo(0, 0);
  refresh();
}
for (const key of Object.keys(pages)) $(key).onclick = () => navigate(key);
$('search').oninput = $('state').onchange = () => {
  if (cache) fleet(...cache);
};
$('period').onchange = () => {
  $('cards').replaceChildren();
  cache = null;
  refresh();
};

function fleet(edges, now, stats) {
  const online = (s) => now - Date.parse(s.last_sync) <= 60000;
  const active = edges.filter(online);
  const alerts = edges.reduce((sum, s) => sum + s.status.alarms.length, 0);
  $('totals').replaceChildren(
    ...[
      ['Sites', edges.length],
      ['Online', active.length],
      ['Offline', edges.length - active.length],
      ['Reported alerts', alerts],
    ].map(([name, count]) => {
      const box = element('div', name);
      box.append(element('strong', count));
      return box;
    }),
  );
  $('period').hidden = page !== 'analytics';
  $('scope').textContent =
    page === 'analytics'
      ? 'Sample averages across all nodes · Sessions and alerts started in this period.'
      : page === 'system'
        ? 'Last reported device states · Offline after 60 seconds without sync.'
        : 'One site per Edge · Open a site for trends and shared pump history.';
  const cards = [];
  for (const site of edges) {
    const { edge_id: id, status: s, nodes } = site;
    const state = online(site) ? 'Online' : 'Offline';
    const filter = $('state').value;
    if (filter && (filter === 'Alerts' ? !s.alarms.length : filter !== state)) continue;
    if (!id.toLowerCase().includes($('search').value.trim().toLowerCase())) continue;
    const card = element('button', '', 'site-card');
    card.onclick = () => navigate('detail', id);
    const heading = element('div', '', 'heading');
    heading.append(element('h2', id), element('span', state, state === 'Online' ? 'good' : 'warn'));
    card.append(heading);
    const grid = element('div', '', 'facts');
    function fact(label, v) {
      const line = element('span', label);
      line.append(element('strong', v));
      grid.append(line);
    }
    const fresh = nodes.filter((n) => now - Date.parse(n.ts) <= s.stale_s * 1000);
    if (page === 'analytics') {
      const row = stats.get(id);
      for (const [key, [name, unit]] of Object.entries(fields)) {
        fact(name, row?.[key] == null ? '—' : value(row[key]) + unit);
      }
      fact('Sessions', row?.runs ?? '—');
      fact('Alerts', row?.alerts ?? '—');
      card.append(element('small', (row?.samples ?? 0) + ' samples'));
    } else if (page === 'system') {
      fact('Database', s.db ? 'Online' : 'Unavailable');
      fact('Automation', s.auto ? 'Enabled' : 'Disabled');
      fact('Fresh nodes', fresh.length + ' / ' + nodes.length);
      fact('Pump', s.pump.toUpperCase());
      fact('Stale after', s.stale_s + ' s');
      fact('Alerts', s.alarms.length);
    } else {
      fact('Fresh nodes', fresh.length + ' / ' + nodes.length);
      fact('Pump', s.pump.toUpperCase());
      const soils = fresh.map((n) => n.soil_pct).filter((v) => v != null);
      fact('Driest soil', soils.length ? value(Math.min(...soils)) + '%' : '—');
      fact('Alerts', s.alarms.length);
    }
    card.append(grid, element('small', 'Last sync · ' + fmt(site.last_sync) + ' ↗'));
    cards.push(card);
  }
  $('cards').replaceChildren(
    ...(cards.length
      ? cards
      : [element('p', edges.length ? 'No matching sites.' : 'Waiting for the first Edge sync.')]),
  );
}

async function refresh() {
  clearTimeout(timer);
  const ticket = ++revision;
  try {
    const { edges, now } = await api('edges');
    if (ticket !== revision) return;
    $('shell').hidden = false;
    $('login').hidden = true;
    for (const key of Object.keys(pages)) $(key).setAttribute('aria-pressed', page === key);
    $('sites').replaceChildren(
      ...edges.map((s) => button(s.edge_id, edge === s.edge_id, () => navigate('detail', s.edge_id))),
    );
    const site = edges.find((s) => s.edge_id === edge);
    $('name').textContent = pages[page] ?? edge;
    $('fleet').hidden = page === 'detail';
    $('sync').hidden = page !== 'detail';
    if (!site) $('view').hidden = true;
    if (page !== 'detail') {
      const stats = page === 'analytics' ? await api('analytics?hours=' + $('period').value) : { sites: [] };
      if (ticket !== revision) return;
      cache = [edges, now, new Map(stats.sites.map((r) => [r.edge_id, r]))];
      fleet(...cache);
    } else if (!site) {
      $('sync').textContent = 'Site unavailable.';
    } else {
      if (!site.nodes.some((n) => n.node_id === node)) node = site.nodes[0]?.node_id;
      const qs = new URLSearchParams({ edge, node: node ?? '', hours: $('hours').value });
      const detail = await api('history?' + qs);
      if (ticket === revision) {
        $('view').hidden = false;
        render(site, now, detail);
      }
    }
    if (ticket === revision) $('error').hidden = true;
  } catch (error) {
    if (ticket !== revision) return;
    if (error.message === 'unauthorized') return login();
    $('shell').hidden = false;
    showError('Refresh failed. Latest data may be out of date. Retrying automatically.');
  } finally {
    if (ticket === revision) timer = setTimeout(refresh, 15000);
  }
}
$('refresh').onclick = refresh;
$('hours').onchange = () => {
  $('plot').replaceChildren();
  $('metrics').replaceChildren();
  $('markers').textContent = '';
  refresh();
};
$('node').onchange = () => {
  $('plot').replaceChildren();
  $('metrics').replaceChildren();
  $('sample').textContent = $('markers').textContent = '';
  node = $('node').value;
  refresh();
};
refresh();
