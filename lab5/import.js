import { pathToFileURL } from 'node:url';
import { db, saveEvents, sourceCounts } from './database.js';

const starttime = '2024-01-01', endtime = '2024-03-01';
const range = `starttime=${starttime}&endtime=${endtime}`;

// Три самостоятельных открытых каталога, не требующих API-ключа.
export const URLS = {
  USGS: `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&eventtype=earthquake&limit=7000&${range}`,
  EMSC: `https://www.seismicportal.eu/fdsnws/event/1/query?format=json&limit=4000&${range}`,
  GEONET: `https://service.geonet.org.nz/fdsnws/event/1/query?format=text&eventtype=earthquake&${range}`
};

function event(source, externalId, time, place, magnitude, magnitudeType, depth, latitude, longitude) {
  const iso = typeof time === 'string' && !/[zZ]|[+-]\d\d:\d\d$/.test(time) ? time + 'Z' : time;
  const date = new Date(iso);
  const number = value => value == null || value === '' ? NaN : Number(value);
  const [mag, dep, lat, lon] = [magnitude, depth, latitude, longitude].map(number);
  if (!externalId || time == null || !Number.isFinite(date.getTime()) || ![mag, dep, lat, lon].every(Number.isFinite)) return null;
  return { id: source + ':' + externalId, source, time: date.toISOString(),
    place: place || 'Unknown', magnitude: mag, magnitudeType: magnitudeType || null,
    depth: dep, latitude: lat, longitude: lon };
}

// Приводим два JSON-формата и один текстовый формат к общей модели.
export function parseEvents(source, text) {
  if (source === 'GEONET') {
    return text.trim().split(/\r?\n/).slice(1).map(line => {
      const [id, time, lat, lon, depth, , , , , type, mag, , place] = line.split('|');
      return event(source, id, time, place, mag, type, depth, lat, lon);
    }).filter(Boolean);
  }
  return JSON.parse(text).features.map(f => {
    const p = f.properties;
    if (source === 'USGS') {
      const [lon, lat, dep] = f.geometry.coordinates;
      return event(source, f.id, p.time, p.place, p.mag, p.magType, dep, lat, lon);
    }
    return event(source, f.id, p.time, p.flynn_region, p.mag, p.magtype, p.depth, p.lat, p.lon);
  }).filter(Boolean);
}

async function download(url, fetcher) {
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetcher(url, { signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.text();
    } catch (error) {
      lastError = error;
      if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 750));
    }
  }
  throw lastError;
}

// Ошибка одного источника не прерывает остальные и не удаляет прежние данные.
let running = null;
export function refreshCatalog(fetcher = fetch) {
  if (running) return running;
  running = (async () => {
    const results = await Promise.all(Object.entries(URLS).map(async ([source, url]) => {
      try {
        const events = parseEvents(source, await download(url, fetcher));
        if (!events.length) throw new Error('Источник вернул пустой набор');
        saveEvents(events);
        return { source, received: events.length, ok: true, message: 'Данные сохранены' };
      } catch (error) {
        return { source, received: 0, ok: false, message: String(error.message) };
      }
    }));
    return { results, total: sourceCounts().reduce((sum, item) => sum + item.count, 0) };
  })().finally(() => { running = null; });
  return running;
}

// npm run import — запуск того же сборщика непосредственно из терминала.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await refreshCatalog();
  console.table(report.results);
  console.log('Всего записей:', report.total);
  db.close();
  if (report.results.some(r => !r.ok) || report.total < 10000) process.exitCode = 1;
}
