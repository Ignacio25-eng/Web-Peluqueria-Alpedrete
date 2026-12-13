// Pruebas de la PROPUESTA _supabase/propuestas/2026-12-11-restricciones-clientas.sql (pendiente de decisión).
// PostgreSQL local (PGlite) con datos ficticios. Mismas variables que contrato-sincronizacion.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const MIGRACION = fs.readFileSync(path.join(aqui, '..', '2026-12-11-equipo-contrato-sincronizacion.sql'), 'utf8');
const PROPUESTA = fs.readFileSync(path.join(aqui, '..', 'propuestas', '2026-12-11-restricciones-clientas.sql'), 'utf8');
const { PGLITE_MODULE, ESQUEMA_SQL, COORDINACION_SQL } = process.env;
const skip = !PGLITE_MODULE || !ESQUEMA_SQL ? 'Faltan PGLITE_MODULE o ESQUEMA_SQL: pruebas omitidas' : false;
const SALON = '00000000-0000-4000-8000-000000000001', ANA = '00000000-0000-4000-8000-000000000002', BEA = '00000000-0000-4000-8000-000000000003';
const dia = n => { const d = new Date(Date.now() + n * 864e5); return d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' }); };

async function preparar() {
  const { PGlite } = await import(pathToFileURL(PGLITE_MODULE).href);
  const db = new PGlite();
  await db.exec(`create role anon nologin; create role authenticated nologin; create role supabase_auth_admin nologin; create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
    insert into auth.users values ('${SALON}','s@ejemplo.test',now()),('${ANA}','ana@equipo.ejemplo.test',now()),('${BEA}','bea@equipo.ejemplo.test',now());`);
  await db.exec(fs.readFileSync(ESQUEMA_SQL, 'utf8'));
  if (COORDINACION_SQL) await db.exec(fs.readFileSync(COORDINACION_SQL, 'utf8'));
  await db.exec(MIGRACION);
  await db.exec(PROPUESTA);
  await db.exec(`insert into salon_usuarios values ('${SALON}');
    insert into personal (id, nombre, email) values (1, 'Ana', 'ana@equipo.ejemplo.test'), (2, 'Bea', 'bea@equipo.ejemplo.test');
    insert into agenda (id, trabajadora_id, fecha, horas, cliente_nombre, cliente_telefono) values
      (500, 1, '${dia(10)}', array['10:00'::time], 'Propia', '600000111'),
      (501, 2, '${dia(10)}', array['10:00'::time], 'Ajena lejana', '600000222'),
      (502, 2, '${dia(1)}',  array['10:00'::time], 'Ajena mañana', '600000333');
    insert into clientes_equipo values (1, 'Anabel', 'Ficticia', '611222333'), (2, 'Bruno', 'Ficticio', '622333444');`);
  return db;
}
async function como(db, uid, sql) {
  await db.exec(`select set_config('request.jwt.claim.sub', '${uid}', false); set role authenticated;`);
  try { return Object.values((await db.query(sql)).rows[0] || {})[0]; } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`); }
}
const telefonos = async (db, uid) => Object.fromEntries((await como(db, uid, `select public.agenda_equipo('${dia(0)}'::date, '${dia(14)}'::date)`)).citas.map(c => [c.cita_id, c.cliente_telefono]));

test('Agenda: teléfono completo en lo propio y en hoy/mañana; enmascarado en el resto; salón ve todo', { skip }, async () => {
  const db = await preparar();
  assert.deepEqual(await telefonos(db, ANA), { 500: '600000111', 501: '••• ••• 222', 502: '600000333' });
  assert.deepEqual(await telefonos(db, BEA), { 500: '••• ••• 111', 501: '600000222', 502: '600000333' });
  assert.deepEqual(await telefonos(db, SALON), { 500: '600000111', 501: '600000222', 502: '600000333' });
  const d = await como(db, ANA, `select public.agenda_equipo('${dia(0)}'::date, '${dia(14)}'::date)`);
  assert.equal(d.contrato, 2); assert.ok(Array.isArray(d.resultados), 'el contrato 2 se conserva');
});

test('Búsqueda: mínimos, límite de frecuencia, salón sin límite y registro sin el texto buscado', { skip }, async () => {
  const db = await preparar();
  assert.deepEqual(await como(db, ANA, `select public.buscar_clientas('an')`), []);
  assert.deepEqual(await como(db, ANA, `select public.buscar_clientas('611')`), []);
  assert.equal((await como(db, ANA, `select public.buscar_clientas('anab')`)).length, 1);
  assert.equal((await como(db, ANA, `select public.buscar_clientas('6112')`))[0].telefono, '611222333', 'la cita necesita el teléfono completo');
  // Ya cuentan 3 búsquedas ('611' vale como texto de 3 letras, aunque no encuentre nada): 27 más llegan a 30
  for (let i = 0; i < 27; i++) await como(db, ANA, `select public.buscar_clientas('bruno')`);
  await assert.rejects(() => como(db, ANA, `select public.buscar_clientas('bruno')`), /Demasiadas búsquedas/);
  assert.equal((await como(db, BEA, `select public.buscar_clientas('bruno')`)).length, 1, 'el límite es por usuario');
  for (let i = 0; i < 35; i++) await como(db, SALON, `select public.buscar_clientas('bruno')`);
  const registro = (await db.query('select * from public.consultas_clientas')).rows;
  assert.ok(!JSON.stringify(registro).match(/bruno|anab|6112/i), 'no se guarda lo buscado');
  assert.equal(await como(db, ANA, 'select count(*)::int from public.consultas_clientas'), 0, 'una trabajadora no ve el registro');
  assert.ok(await como(db, SALON, 'select count(*)::int from public.consultas_clientas') > 60);
});
