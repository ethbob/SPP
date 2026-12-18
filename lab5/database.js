import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SOURCES = {
  USGS: { code: 'USGS', name: 'US Geological Survey', website: 'https://earthquake.usgs.gov/' },
  EMSC: { code: 'EMSC', name: 'European-Mediterranean Seismological Centre', website: 'https://www.emsc-csem.org/' },
  GEONET: { code: 'GEONET', name: 'GeoNet (New Zealand)', website: 'https://www.geonet.org.nz/' }
};

const path = process.env.DB_PATH || fileURLToPath(new URL('./data/catalog.sqlite', import.meta.url));
if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
export const db = new DatabaseSync(path);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    time TEXT NOT NULL,
    place TEXT NOT NULL,
    magnitude REAL NOT NULL,
    magnitude_type TEXT,
    depth REAL NOT NULL,
    latitude REAL NOT NULL,
    longitude REAL NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_events_time ON events(time DESC, id);
  CREATE INDEX IF NOT EXISTS idx_events_magnitude ON events(magnitude DESC, id);
  CREATE INDEX IF NOT EXISTS idx_events_source_time ON events(source, time DESC, id);
  CREATE INDEX IF NOT EXISTS idx_events_source_magnitude ON events(source, magnitude DESC, id);
`);

// Одна транзакция на источник: либо сохраняем весь набор, либо ни одной записи.
export function saveEvents(events) {
  const upsert = db.prepare(`
    INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      time=excluded.time, place=excluded.place, magnitude=excluded.magnitude,
      magnitude_type=excluded.magnitude_type, depth=excluded.depth,
      latitude=excluded.latitude, longitude=excluded.longitude
  `);
  db.exec('BEGIN');
  try {
    for (const e of events) upsert.run(e.id, e.source, e.time, e.place, e.magnitude,
      e.magnitudeType, e.depth, e.latitude, e.longitude);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function sourceCounts() {
  const rows = db.prepare('SELECT source, COUNT(*) AS count FROM events GROUP BY source').all();
  return Object.values(SOURCES).map(source => ({
    source, count: rows.find(row => row.source === source.code)?.count ?? 0
  }));
}

export function findEvents({ search, source, minMagnitude, sort = 'TIME_DESC', page = 1, pageSize = 25 }) {
  if (!Number.isInteger(page) || page < 1 || page > 1_000_000 ||
      !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new Error('page: 1–1000000, pageSize: 1–100');
  }

  const conditions = [], params = [];
  if (source) { conditions.push('source = ?'); params.push(source); }
  if (minMagnitude != null) { conditions.push('magnitude >= ?'); params.push(minMagnitude); }
  if (search?.trim()) {
    conditions.push('place LIKE ?');
    params.push('%' + search.trim() + '%');
  }
  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
  // Название столбца и направление выбираем только из заранее известных вариантов.
  const orders = {
    TIME_DESC: 'time DESC, id', TIME_ASC: 'time ASC, id',
    MAG_DESC: 'magnitude DESC, id', MAG_ASC: 'magnitude ASC, id'
  };
  const order = orders[sort] || orders.TIME_DESC;
  const total = db.prepare(`SELECT COUNT(*) AS total FROM events ${where}`).get(...params).total;
  const rows = db.prepare(`
    SELECT * FROM events ${where} ORDER BY ${order} LIMIT ? OFFSET ?
  `).all(...params, pageSize, (page - 1) * pageSize);

  return { total, page, pageSize, items: rows.map(row => ({
    id: row.id, time: row.time, magnitude: row.magnitude,
    magnitudeType: row.magnitude_type, depth: row.depth,
    source: SOURCES[row.source],
    location: {
      name: row.place,
      coordinates: { latitude: row.latitude, longitude: row.longitude }
    }
  })) };
}
