import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const temp = mkdtempSync(join(tmpdir(), 'spp-lab5-'));
process.env.DB_PATH = join(temp, 'test.sqlite');
// Тесты работают на копии каталога: исходная база не меняется.
copyFileSync(new URL('./data/catalog.sqlite', import.meta.url), process.env.DB_PATH);

const { app } = await import('./server.js');
const { db, saveEvents, sourceCounts } = await import('./database.js');
const { refreshCatalog } = await import('./import.js');
const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const url = `http://127.0.0.1:${server.address().port}/graphql`;

async function request(query, variables) {
  const res = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables })
  });
  assert.equal(res.status, 200);
  return res.json();
}
async function gql(query, variables) {
  const result = await request(query, variables);
  assert.equal(result.errors, undefined);
  return result.data;
}

test('В базе не менее 10000 записей из трех источников', async () => {
  const { sources, events } = await gql('{ sources { source { code } count } events { total } }');
  assert.equal(sources.length, 3);
  assert.ok(sources.every(s => s.count > 0));
  assert.ok(events.total >= 10000);
  assert.equal(events.total, sources.reduce((sum, s) => sum + s.count, 0));
});

test('Поиск, фильтрация, сортировка, пагинация и вложенность', async () => {
  const query = `query($page: Int!, $search: String!) {
    events(source: GEONET, search: $search, minMagnitude: 2, sort: MAG_DESC, page: $page, pageSize: 5) {
      total items { id magnitude source { code } location { name coordinates { latitude longitude } } }
    }
  }`;
  const a = (await gql(query, { page: 1, search: 'km' })).events;
  const b = (await gql(query, { page: 2, search: 'km' })).events;
  assert.ok(a.total > 5);
  assert.equal(a.items.length, 5);
  assert.equal(b.items.length, 5);
  assert.ok(a.items.every(x => x.source.code === 'GEONET' && x.magnitude >= 2 &&
    /km/i.test(x.location.name) && Number.isFinite(x.location.coordinates.latitude)));
  assert.ok(a.items.every((x, i) => i === 0 || a.items[i-1].magnitude >= x.magnitude));
  assert.ok(a.items.every(x => !b.items.some(y => x.id === y.id)));
});

test('GraphQL возвращает только запрошенные поля', async () => {
  const a = await gql('{ events(pageSize:1) { items { magnitude } } }');
  assert.deepEqual(Object.keys(a.events.items[0]), ['magnitude']);
  const b = await gql('{ events(pageSize:1) { items { magnitude location { coordinates { latitude } } } } }');
  assert.deepEqual(Object.keys(b.events.items[0].location.coordinates), ['latitude']);
});

test('Недопустимый размер страницы отвергается', async () => {
  const result = await request('{ events(pageSize:101) { total } }');
  assert.ok(result.errors?.length);
});

test('Данные сохраняются при отказе внешних API, повторные записи не дублируются', async () => {
  const before = sourceCounts().map(s => s.count);
  const event = db.prepare('SELECT * FROM events LIMIT 1').get();
  saveEvents([{
    id: event.id, source: event.source, time: event.time, place: event.place,
    magnitude: event.magnitude, magnitudeType: event.magnitude_type, depth: event.depth,
    latitude: event.latitude, longitude: event.longitude
  }]);
  assert.deepEqual(sourceCounts().map(s => s.count), before);
  const report = await refreshCatalog(async () => { throw new Error('test network failure'); });
  assert.ok(report.results.every(r => !r.ok));
  assert.deepEqual(sourceCounts().map(s => s.count), before);
  assert.ok((await gql('{ events(pageSize:5) { items { id } } }')).events.items.length === 5);
});

test('Один источник недоступен, другие сохраняются', async () => {
  const before = sourceCounts().map(s => s.count);
  const geonet = '#Header\nTEST|2024-01-03T00:00:00|-40|170|10|GNS|GNS|GNS|TEST|ML|3.5|GNS|Test place|earthquake';
  const usgs = JSON.stringify({ features: [{ id: 'TEST', properties: {
    time: Date.parse('2024-01-03'), mag: 4, place: 'Test place', magType: 'ml'
  }, geometry: { coordinates: [100, 40, 20] } }] });
  const result = await refreshCatalog(async url => {
    if (url.includes('seismicportal')) throw new Error('test offline');
    return { ok: true, text: async () => url.includes('geonet') ? geonet : usgs };
  });
  assert.deepEqual(result.results.map(x => x.ok), [true, false, true]);
  assert.deepEqual(sourceCounts().map(s => s.count), [before[0]+1, before[1], before[2]+1]);
});

test('Запросы к каталогу: измеряем время и проверяем объем выдачи', async () => {
  const times = [];
  for (let i = 0; i < 30; i++) {
    const start = performance.now();
    const data = await gql('{ events(source: USGS, sort: MAG_DESC, page: 4, pageSize: 25) { total items { id magnitude location { name } } } }');
    times.push(performance.now() - start);
    assert.equal(data.events.items.length, 25);
  }
  times.sort((a,b) => a-b);
  console.log('Локальные HTTP-запросы, 30 шт.; median:', times[15].toFixed(2), 'ms; p95:', times[28].toFixed(2), 'ms');
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
  db.close();
  rmSync(temp, { recursive: true, force: true });
});
