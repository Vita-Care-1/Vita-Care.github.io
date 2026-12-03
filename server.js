
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const DATA_DIR = path.resolve(process.env.DATOS_DIR || path.join(ROOT, 'datos'));
const COOKIE_NAME = 'vitacare_session';
const SESSION_LIFETIME = 1000 * 60 * 60 * 24 * 7;
const allowedAssets = new Set(['.html', '.css', '.js', '.jpeg', '.jpg', '.png', '.webp', '.avif', '.gif', '.svg', '.ico']);
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const attempts = new Map();
const weekdays = new Set(['Lunes','Martes','Miércoles','Jueves','Viernes','Sábado','Domingo']);
const categorías = new Set(['Pastilleros', 'Medicamentos', 'Objetos de curación', 'Dispositivos de apoyo', 'Salud sexual']);

fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(path.join(DATA_DIR, 'vitacare.sqlite'));
db.exec(`PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account TEXT NOT NULL COLLATE NOCASE UNIQUE,
    name TEXT NOT NULL,
    birth_date TEXT NOT NULL,
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
  CREATE TABLE IF NOT EXISTS shopping_carts (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    items_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS medications (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    first_time TEXT NOT NULL,
    every_hours INTEGER NOT NULL,
    weekdays_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_med_user ON medications(user_id);
  CREATE TABLE IF NOT EXISTS medication_doses (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    med_id TEXT NOT NULL REFERENCES medications(id) ON DELETE CASCADE,
    dose_date TEXT NOT NULL,
    dose_time TEXT NOT NULL,
    taken_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, med_id, dose_date, dose_time)
  );
`);

const newMedicineColumns = {
  stock: 'INTEGER NOT NULL DEFAULT 0',
  dose_quantity: 'INTEGER NOT NULL DEFAULT 1',
  min_stock: 'INTEGER NOT NULL DEFAULT 3',
  start_date: "TEXT NOT NULL DEFAULT '2020-01-01'",
  duration_days: 'INTEGER NOT NULL DEFAULT 36500',
  compartment: "TEXT NOT NULL DEFAULT 'Semanal'"
};
const existingMedicineColumns = new Set(db.prepare('PRAGMA table_info(medications)').all().map(c => c.name));
for (const [column, sql] of Object.entries(newMedicineColumns)) {
  if (!existingMedicineColumns.has(column)) db.exec(`ALTER TABLE medications ADD COLUMN ${column} ${sql}`);
}

const userPublic = row => row ? ({ account: row.account, name: row.name, gmail: row.email }) : null;
const hashToken = token => crypto.createHash('sha256').update(token).digest('hex');
const passwordHash = (password, salt) => crypto.scryptSync(password, salt, 64).toString('hex');
const parseCookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(s => s.trim().split('=').map(decodeURIComponent)).filter(x => x.length === 2));

function respond(res, status, data, extra = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(JSON.stringify(data));
}
function cookieHeader(token, maxAgeSeconds) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secure}`;
}
function getSession(req) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  return db.prepare(`SELECT u.account, u.name, u.email, u.id FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?`).get(hashToken(token), Date.now()) || null;
}
function isAdult(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const birth = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(birth.valueOf()) || birth.toISOString().slice(0, 10) !== date) return false;
  const now = new Date();
  let age = now.getUTCFullYear() - birth.getUTCFullYear();
  if ((now.getUTCMonth() < birth.getUTCMonth()) || (now.getUTCMonth() === birth.getUTCMonth() && now.getUTCDate() < birth.getUTCDate())) age--;
  return age >= 18 && age < 120;
}
function rateLimited(req) {
  const address = req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const item = attempts.get(address) || { windowStart: now, count: 0 };
  if (now - item.windowStart > 15 * 60 * 1000) { item.windowStart = now; item.count = 0; }
  item.count++;
  attempts.set(address, item);
  if (attempts.size > 3000) for (const [key, val] of attempts) if (now - val.windowStart > 15 * 60 * 1000) attempts.delete(key);
  return item.count > 30;
}
async function readJSON(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16_384) throw new Error('El formulario es demasiado grande.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('El formulario no tiene un formato válido.'); }
}
function validOrigin(req) {
  if (!req.headers.origin) return true;
  try { return new URL(req.headers.origin).host === req.headers.host; } catch { return false; }
}
function normalizeCart(raw) {
  if (!Array.isArray(raw) || raw.length > 80) throw new Error('Carrito inválido.');
  const items = new Map();
  for (const item of raw) {
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    const category = typeof item?.category === 'string' ? item.category.trim() : '';
    const price = Number(item?.price);
    const count = Number(item?.quantity);
    const image = typeof item?.icon === 'string' ? item.icon.trim() : '';
    if (!name || name.length > 120 || !categorías.has(category) ||
        !Number.isFinite(price) || price < 0 || price > 100000 ||
        !Number.isInteger(count) || count < 1 || count > 50 ||
        image.length > 180) throw new Error('Revisa el nombre, categoría, precio y cantidad del producto.');
    const icon = /^img\/productos\/[\w/.-]+\.(?:jpg|jpeg|png|webp)$/i.test(image) ? image : '';
    const key = category + '|' + name;
    if (items.has(key)) items.get(key).quantity = Math.min(50,items.get(key).quantity + count);
    else items.set(key,{name,category,price,quantity:count,icon});
  }
  return [...items.values()];
}
function isoDateValid(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(d.valueOf()) && d.toISOString().slice(0,10) === value;
}
function validMedicine(body) {
  const name = typeof body?.name === 'string' ? body.name.trim().replace(/\s+/g,' ') : '';
  const time = String(body?.time || '');
  const interval = Number(body?.interval);
  const days = body?.days;
  const doseQuantity = Number(body?.doseQuantity ?? 1);
  const stock = Number(body?.stock ?? 0);
  const minStock = Number(body?.minStock ?? 3);
  const startDate = String(body?.startDate || new Date().toISOString().slice(0,10));
  const durationDays = Number(body?.durationDays ?? 30);
  const compartment = String(body?.compartment || 'Semanal');
  if (!name || name.length > 100 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
      ![4,6,8,12,24].includes(interval) || !Array.isArray(days) || days.length < 1 ||
      days.length > 7 || new Set(days).size !== days.length || days.some(day => !weekdays.has(day)) ||
      !Number.isInteger(doseQuantity) || doseQuantity < 1 || doseQuantity > 50 ||
      !Number.isInteger(stock) || stock < 0 || stock > 100000 ||
      !Number.isInteger(minStock) || minStock < 0 || minStock > 100000 ||
      !isoDateValid(startDate) || !Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650 ||
      !['Semanal','EXTRA'].includes(compartment)) {
    throw new Error('Revisa el medicamento, la frecuencia, el tratamiento, el inventario y los días.');
  }
  return { name, time, interval, days, doseQuantity, stock, minStock, startDate, durationDays, compartment };
}
function medPublic(row) {
  return { id: row.id, name: row.name, time: row.first_time, interval: row.every_hours,
    days: JSON.parse(row.weekdays_json), doseQuantity: row.dose_quantity, stock: row.stock,
    minStock: row.min_stock, startDate: row.start_date, durationDays: row.duration_days,
    compartment: row.compartment };
}
function isScheduledDose(med, date, time) {
  if (!isoDateValid(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return false;
  const ref = new Date(`${date}T12:00:00Z`);
  const allowedWeekdays = ['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'];
  const startMinutes = Number(med.first_time.slice(0,2))*60 + Number(med.first_time.slice(3));
  const targetMinutes = Number(time.slice(0,2))*60 + Number(time.slice(3));
  const first = new Date(`${med.start_date}T12:00:00Z`).getTime();
  for (let offset=0; offset<=1; offset++) {
    const source = new Date(ref.getTime() - offset*86400000);
    const sTime = source.getTime();
    if (sTime < first || sTime >= first + med.duration_days*86400000) continue;
    if (!JSON.parse(med.weekdays_json).includes(allowedWeekdays[source.getUTCDay()])) continue;
    for (let count=0; count < 24/med.every_hours; count++) {
      const absolute = startMinutes + count*med.every_hours*60;
      if (Math.floor(absolute/1440)===offset && absolute%1440===targetMinutes) return true;
    }
  }
  return false;
}
async function api(req, res, url) {
  const pathname = url.pathname;
  if (req.method === 'GET' && pathname === '/api/session') {
    return respond(res, 200, { user: userPublic(getSession(req)) });
  }
  if (pathname === '/api/cart' || pathname === '/api/meds' || pathname === '/api/doses' ||
      pathname.startsWith('/api/meds/')) {
    const user = getSession(req);
    if (!user) return respond(res, 401, { error: 'Inicia sesión para sincronizar tus datos.' });
    if (req.method !== 'GET' && !validOrigin(req)) return respond(res, 403, { error: 'Solicitud no permitida.' });
    if (pathname === '/api/cart') {
      if (req.method === 'GET') {
        const row = db.prepare('SELECT items_json FROM shopping_carts WHERE user_id=?').get(user.id);
        return respond(res, 200, { items: row ? JSON.parse(row.items_json) : [] });
      }
      if (req.method === 'PUT') {
        let items;
        try { items = normalizeCart((await readJSON(req)).items); }
        catch (err) { return respond(res, 400, { error: err.message }); }
        db.prepare(`INSERT INTO shopping_carts (user_id,items_json,updated_at) VALUES (?,?,?)
          ON CONFLICT(user_id) DO UPDATE SET items_json=excluded.items_json,updated_at=excluded.updated_at`)
          .run(user.id, JSON.stringify(items), Date.now());
        return respond(res, 200, { items });
      }
    }
    if (pathname === '/api/meds') {
      if (req.method === 'GET') {
        const meds = db.prepare('SELECT * FROM medications WHERE user_id=? ORDER BY created_at,id').all(user.id).map(medPublic);
        const recent = db.prepare('SELECT med_id,dose_date,dose_time,taken_at FROM medication_doses WHERE user_id=? AND dose_date>=?')
          .all(user.id, new Date(Date.now() - 9*86400000).toISOString().slice(0,10));
        return respond(res, 200, { meds, doses: recent });
      }
      if (req.method === 'POST') {
        let med;
        try { med = validMedicine(await readJSON(req)); } catch (err) { return respond(res, 400, { error: err.message }); }
        const id = crypto.randomUUID();
        db.prepare(`INSERT INTO medications
          (id,user_id,name,first_time,every_hours,weekdays_json,created_at,stock,dose_quantity,min_stock,start_date,duration_days,compartment)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(id, user.id, med.name, med.time, med.interval, JSON.stringify(med.days), Date.now(),
            med.stock, med.doseQuantity, med.minStock, med.startDate, med.durationDays, med.compartment);
        return respond(res, 201, { med: { id, ...med } });
      }
    }
    if (pathname.startsWith('/api/meds/') && pathname.endsWith('/stock')) {
      const id = decodeURIComponent(pathname.slice('/api/meds/'.length, -'/stock'.length));
      if (!/^[a-f0-9-]{36}$/i.test(id)) return respond(res, 400, { error: 'Identificador inválido.' });
      if (req.method !== 'PATCH') return respond(res,405,{error:'Método no permitido.'});
      let body;
      try { body = await readJSON(req); } catch (err) { return respond(res,400,{error:err.message}); }
      const stock = Number(body.stock);
      if (!Number.isInteger(stock) || stock < 0 || stock > 100000) return respond(res,400,{error:'La cantidad debe ser un entero entre 0 y 100000.'});
      const result = db.prepare('UPDATE medications SET stock=? WHERE id=? AND user_id=?').run(stock,id,user.id);
      return respond(res,result.changes?200:404,result.changes?{ok:true,stock}:{error:'Medicamento no encontrado.'});
    }
    if (pathname.startsWith('/api/meds/')) {
      const id = decodeURIComponent(pathname.slice('/api/meds/'.length));
      if (!/^[a-f0-9-]{36}$/i.test(id)) return respond(res, 400, { error: 'Identificador inválido.' });
      if (req.method === 'DELETE') {
        const result = db.prepare('DELETE FROM medications WHERE id=? AND user_id=?').run(id,user.id);
        return respond(res, result.changes ? 200 : 404, result.changes ? { ok:true } : { error:'No se encontró el medicamento.' });
      }
      if (req.method === 'PUT') {
        let med;
        try { med = validMedicine(await readJSON(req)); } catch (err) { return respond(res, 400, { error: err.message }); }
        const result = db.prepare(`UPDATE medications SET name=?,first_time=?,every_hours=?,weekdays_json=?,
          stock=?,dose_quantity=?,min_stock=?,start_date=?,duration_days=?,compartment=? WHERE id=? AND user_id=?`)
          .run(med.name,med.time,med.interval,JSON.stringify(med.days),med.stock,med.doseQuantity,med.minStock,
            med.startDate,med.durationDays,med.compartment,id,user.id);
        return respond(res, result.changes ? 200 : 404, result.changes ? { med:{ id,...med } } : { error:'No se encontró el medicamento.' });
      }
    }
    if (pathname === '/api/doses' && req.method === 'POST') {
      let body;
      try { body = await readJSON(req); } catch (err) { return respond(res,400,{error:err.message}); }
      const id = String(body.medId || '');
      const date = String(body.date || '');
      const time = String(body.time || '');
      if (!/^[a-f0-9-]{36}$/i.test(id) || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
          !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
          !db.prepare('SELECT id FROM medications WHERE id=? AND user_id=?').get(id,user.id))
        return respond(res,400,{error:'La toma indicada no es válida.'});
      try {
        db.exec('BEGIN IMMEDIATE');
        const med = db.prepare('SELECT * FROM medications WHERE id=? AND user_id=?').get(id,user.id);
        if (!med || !isScheduledDose(med,date,time)) {
          db.exec('ROLLBACK');
          return respond(res,400,{error:'La toma no corresponde al tratamiento programado.'});
        }
        const previous = db.prepare('SELECT 1 FROM medication_doses WHERE user_id=? AND med_id=? AND dose_date=? AND dose_time=?')
          .get(user.id,id,date,time);
        if (body.taken === false) {
          if (previous) {
            db.prepare('DELETE FROM medication_doses WHERE user_id=? AND med_id=? AND dose_date=? AND dose_time=?').run(user.id,id,date,time);
            db.prepare('UPDATE medications SET stock=stock+? WHERE id=? AND user_id=?').run(med.dose_quantity,id,user.id);
          }
        } else if (!previous) {
          if (med.stock < med.dose_quantity) {
            db.exec('ROLLBACK');
            return respond(res,409,{error:'No hay existencias suficientes registradas. Revisa o repón el inventario antes de confirmar.'});
          }
          db.prepare('UPDATE medications SET stock=stock-? WHERE id=? AND user_id=?').run(med.dose_quantity,id,user.id);
          db.prepare('INSERT INTO medication_doses (user_id,med_id,dose_date,dose_time,taken_at) VALUES (?,?,?,?,?)')
            .run(user.id,id,date,time,Date.now());
        }
        const remaining = db.prepare('SELECT stock,min_stock FROM medications WHERE id=? AND user_id=?').get(id,user.id);
        db.exec('COMMIT');
        return respond(res,200,{ok:true,taken:body.taken !== false,stock:remaining.stock,lowStock:remaining.stock<=remaining.min_stock});
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {  }
        throw err;
      }
    }
    return respond(res,405,{error:'Método no permitido.'});
  }
  if (req.method !== 'POST' || !['/api/register', '/api/login', '/api/logout'].includes(pathname)) {
    return respond(res, 404, { error: 'Ruta no encontrada.' });
  }
  if (!validOrigin(req)) return respond(res, 403, { error: 'Solicitud no permitida.' });
  if (pathname === '/api/logout') {
    const token = parseCookies(req)[COOKIE_NAME];
    if (token && /^[a-f0-9]{64}$/.test(token)) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
    return respond(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader('', 0) });
  }
  if (rateLimited(req)) return respond(res, 429, { error: 'Demasiados intentos. Inténtalo de nuevo más tarde.' });
  const body = await readJSON(req);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return respond(res, 400, { error: 'Datos de formulario inválidos.' });
  if (pathname === '/api/register') {
    const account = String(body.account || '').trim();
    const name = String(body.name || '').trim().replace(/\s+/g, ' ');
    const birthDate = String(body.birthDate || '').trim();
    const gmail = String(body.gmail || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (!account || account.length > 60 || !name || name.length > 120 || !isAdult(birthDate)) return respond(res, 400, { error: 'Revisa el ID, el nombre y la fecha de nacimiento (18 años o más).' });
    if (!/^[^\s@]+@gmail\.com$/.test(gmail) || gmail.length > 254) return respond(res, 400, { error: 'Ingresa una dirección válida de Gmail.' });
    if (password.length < 8 || Buffer.byteLength(password, 'utf8') > 1024) return respond(res, 400, { error: 'Utiliza una contraseña de al menos 8 caracteres.' });
    const salt = crypto.randomBytes(24).toString('hex');
    try {
      db.prepare(`INSERT INTO users (account,name,birth_date,email,password_salt,password_hash,created_at)
        VALUES (?,?,?,?,?,?,?)`).run(account, name, birthDate, gmail, salt, passwordHash(password, salt), Date.now());
    } catch (err) {
      if (err.errcode === 2067 || err.errcode === 1555 || /UNIQUE constraint failed/.test(err.message)) return respond(res, 409, { error: 'Ese correo o número de cuenta ya está registrado.' });
      throw err;
    }
    return respond(res, 201, { ok: true, message: 'Cuenta creada. Ya puedes iniciar sesión.' });
  }
  const name = String(body.name || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const gmail = String(body.gmail || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!gmail || !password) return respond(res, 400, { error: 'Ingresa tu correo y contraseña.' });
  const found = db.prepare('SELECT * FROM users WHERE email = ?').get(gmail);
  const salt = found?.password_salt || '000000000000000000000000';
  const expected = Buffer.from(found?.password_hash || '0'.repeat(128), 'hex');
  const actual = Buffer.from(passwordHash(password, salt), 'hex');
  if (!found || !crypto.timingSafeEqual(expected, actual) || (name && found.name.toLowerCase() !== name)) {
    return respond(res, 401, { error: 'Nombre, correo o contraseña incorrectos.' });
  }
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  db.prepare('INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)').run(hashToken(token), found.id, Date.now() + SESSION_LIFETIME);
  return respond(res, 200, { ok: true, user: userPublic(found) }, { 'Set-Cookie': cookieHeader(token, Math.round(SESSION_LIFETIME / 1000)) });
}

const app = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return respond(res, 405, { error: 'Método no permitido.' });
    let requestPath;
    try { requestPath = decodeURIComponent(url.pathname); } catch { return respond(res, 400, { error: 'Ruta inválida.' }); }
    if (requestPath === '/') requestPath = '/index.html';
    const target = path.resolve(ROOT, '.' + requestPath);
    const segments = requestPath.split('/');
    const ext = path.extname(target).toLowerCase();
    if (!target.startsWith(ROOT + path.sep) || segments.some(s => s.startsWith('.')) ||
      requestPath === '/server.js' || !allowedAssets.has(ext)) return respond(res, 404, { error: 'Recurso no encontrado.' });
    fs.stat(target, (err, stat) => {
      if (err || !stat.isFile()) return respond(res, 404, { error: 'Recurso no encontrado.' });
      res.writeHead(200, { 'Content-Type': mime[ext], 'X-Content-Type-Options': 'nosniff', 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600' });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(target).pipe(res);
    });
  } catch (err) {
    console.error('[VitaCare]', err);
    if (!res.headersSent) respond(res, 500, { error: err.message?.includes('formulario') ? err.message : 'No se pudo completar la solicitud.' });
  }
});
app.listen(PORT, '0.0.0.0', () => console.log(`VitaCare listo: http://localhost:${PORT}`));
