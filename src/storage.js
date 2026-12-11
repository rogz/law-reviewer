// Storage monitor: how full the database (Neon) and the server's disk are.
// No timer of its own: a timer would keep waking the Neon database, which sleeps when the site is quiet. Each time an admin
// opens the dashboard, today's size is written to storage_log (one row a day), so growth can be shown over time.
const fs = require('fs');
const db = require('./db');
const { getSettings } = require('./settings');

const MB = 1024 * 1024;
const WARN_PCT = 80;

// The parts worth naming, in plain words; everything else is "Other"
const PARTS = [
  ['answers', "Students' answers and grades"],
  ['questions', 'Questions and rubrics'],
  ['avatars', 'Profile photos'],
  ['course_images', 'Course pictures'],
  ['events', 'Quiz logs (leaving the page, etc.)'],
  ['sessions', 'Sign-ins'],
  ['attempts', 'Quiz tries'],
];

function disk() {
  try {
    const s = fs.statfsSync(process.env.STORAGE_DISK_PATH || '/');
    const total = s.blocks * s.bsize, free = s.bavail * s.bsize;
    return { total, free, used: total - free, pct: total ? Math.round(((total - free) / total) * 1000) / 10 : 0 };
  } catch (e) {
    return null;
  }
}

async function usage() {
  const s = await getSettings();
  const used = Number((await db.one('SELECT pg_database_size(current_database())::bigint AS n')).n);
  const rows = await db.many(`SELECT c.relname AS name, pg_total_relation_size(c.oid)::bigint AS n
    FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE c.relkind = 'r' AND ns.nspname = current_schema()`);
  const size = new Map(rows.map((r) => [r.name, Number(r.n)]));
  const named = PARTS.map(([t, label]) => ({ label, bytes: size.get(t) || 0 }));
  const tables = rows.reduce((a, r) => a + Number(r.n), 0);
  const parts = [...named, { label: "The database's own files (always there)", bytes: Math.max(0, used - tables) }]
    .filter((p) => p.bytes > 0).sort((a, b) => b.bytes - a.bytes);
  const other = Math.max(0, tables - named.reduce((a, p) => a + p.bytes, 0));
  if (other) parts.push({ label: 'Other', bytes: other });
  const limit = (Number(s.storageLimitMb) || 0) * MB;

  // today's size, for growth over time (one row a day)
  await db.query(`INSERT INTO storage_log (day, db_bytes) VALUES (current_date, $1)
    ON CONFLICT (day) DO UPDATE SET db_bytes = EXCLUDED.db_bytes`, [used]);
  const first = await db.one(`SELECT day::text AS day, db_bytes FROM storage_log WHERE day >= current_date - 90 ORDER BY day LIMIT 1`);
  let perMonth = null, monthsLeft = null;
  if (first) {
    const days = Math.round((Date.now() - new Date(first.day + 'T00:00:00Z').getTime()) / 86400000);
    if (days >= 7) {
      perMonth = Math.max(0, ((used - Number(first.db_bytes)) / days) * 30);
      if (limit && perMonth > 0) monthsLeft = Math.max(0, (limit - used) / perMonth);
    }
  }
  const d = disk();
  const pct = limit ? Math.round((used / limit) * 1000) / 10 : null;
  return {
    database: { used, limit, pct, parts, perMonth, monthsLeft, warn: pct !== null && pct >= WARN_PCT },
    disk: d && { ...d, warn: d.pct >= WARN_PCT },
    warnPct: WARN_PCT,
  };
}

module.exports = { usage, WARN_PCT };
