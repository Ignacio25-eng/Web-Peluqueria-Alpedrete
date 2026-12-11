// Concurrencia del contrato 2 con VARIAS CONEXIONES independientes a un PostgreSQL 17 local y desechable
// (paquete embedded-postgres, gratuito, instalado fuera del repositorio). Datos ficticios; sin red.
//
//   $env:EMBEDDED_PG_MODULE = 'C:\ruta\node_modules\embedded-postgres\dist\index.js'
//   $env:PG_MODULE          = 'C:\ruta\node_modules\pg\lib\index.js'
//   $env:ESQUEMA_SQL        = 'C:\ruta\app-del-salon\supabase\esquema.sql'
//   $env:COORDINACION_SQL   = 'C:\ruta\coordinacion-agendas.sql'   # OBLIGATORIA (requisito de la migración)
//   node --test _supabase/pruebas/concurrencia.test.mjs
// Sin esas variables las pruebas se OMITEN (no se dan por superadas).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const MIGRACION = fs.readFileSync(path.join(aqui, '..', '2026-12-11-equipo-contrato-sincronizacion.sql'), 'utf8');
const REVERTIR = fs.readFileSync(path.join(aqui, '..', '2026-12-11-equipo-contrato-sincronizacion-revertir.sql'), 'utf8');
const { EMBEDDED_PG_MODULE, PG_MODULE, ESQUEMA_SQL, COORDINACION_SQL, SIMULAR_PRODUCCION_SQL } = process.env;
// Identidades permanentes (W2): fichas y citas con uid estable
const UID_ANA = 'aaaaaaaa-1111-4000-8000-000000000001', UID_BEA = 'bbbbbbbb-2222-4000-8000-000000000002';
const uidCita = id => '00000000-0000-4000-9000-' + String(id).padStart(12, '0');
const omitir = !EMBEDDED_PG_MODULE || !PG_MODULE || !ESQUEMA_SQL || !COORDINACION_SQL ? 'Faltan EMBEDDED_PG_MODULE, PG_MODULE, ESQUEMA_SQL o COORDINACION_SQL: pruebas de concurrencia omitidas' : false;

const SALON = '00000000-0000-4000-8000-000000000001';
const ANA   = '00000000-0000-4000-8000-000000000002';
const BEA   = '00000000-0000-4000-8000-000000000003';
const FECHA = (() => { const d = new Date(); d.setDate(d.getDate() + 10); return d.toISOString().slice(0, 10); })();
const uuid = () => crypto.randomUUID();

let servidor, Client, puerto, clave, abiertas = [];
before(async () => {
  if (omitir) return;
  const { default: EmbeddedPostgres } = await import(pathToFileURL(EMBEDDED_PG_MODULE).href);
  Client = createRequire(import.meta.url)(PG_MODULE).Client;
  puerto = 54000 + Math.floor(Math.random() * 800);
  clave = crypto.randomBytes(12).toString('hex');   // solo para esta instancia local y desechable
  servidor = new EmbeddedPostgres({ databaseDir: fs.mkdtempSync(path.join(os.tmpdir(), 'equipo-pg-')), user: 'postgres', password: clave, port: puerto, persistent: false, onLog: () => {}, onError: () => {} });
  await servidor.initialise();
  await servidor.start();
  const c = await conectar('postgres');
  await c.query(`create role anon nologin; create role authenticated nologin; create role supabase_auth_admin nologin;`);
  await c.end();
});
after(async () => {
  for (const c of abiertas) await c.end().catch(() => {});
  if (servidor) await servidor.stop();
});

async function conectar(base, uid) {
  const c = new Client({ host: '127.0.0.1', port: puerto, user: 'postgres', password: clave, database: base });
  await c.connect();
  c.on('error', () => {});
  abiertas.push(c);
  if (uid) { await c.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid]); await c.query('set role authenticated'); }
  return c;
}

let n = 0;
async function baseNueva({ coordinacion = true, migrar = true } = {}) {
  const nombre = 'equipo_' + (++n) + '_' + process.pid;
  const admin = await conectar('postgres');
  await admin.query(`create database ${nombre} encoding 'UTF8' template template0 lc_collate 'C' lc_ctype 'C'`);   // como Supabase
  await admin.end();
  const db = await conectar(nombre);
  await db.query(`
    create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
    insert into auth.users values ('${SALON}','salon@ejemplo.test',now()),('${ANA}','ana@equipo.ejemplo.test',now()),('${BEA}','bea@equipo.ejemplo.test',now());`);
  await db.query(fs.readFileSync(ESQUEMA_SQL, 'utf8'));
  if (SIMULAR_PRODUCCION_SQL) await db.query(fs.readFileSync(SIMULAR_PRODUCCION_SQL, 'utf8'));
  if (coordinacion) await db.query(fs.readFileSync(COORDINACION_SQL, 'utf8'));
  const avisos = [];
  db.on('notice', a => avisos.push(a.message));
  if (migrar) await db.query(MIGRACION);
  await db.query(`
    insert into public.salon_usuarios values ('${SALON}');
    insert into public.horario (dia, abierto, apertura, cierre) select d, true, '09:00', '20:00' from generate_series(0, 6) d;
    insert into public.servicios_equipo (id, nombre, seccion, duracion, orden) values (1, 'Corte ficticio', 'Peluquería', 30, 1);`);
  const ctx = { nombre, db, generacion: 0, avisos };
  ctx.como = uid => conectar(nombre, uid);
  await publicar(ctx, [{ id: 500, trabajadora_id: 1, fecha: FECHA, horas: ['10:00'], servicio_ids: [1], servicios: 'Corte ficticio', cliente_nombre: 'Clienta', estado: 'pendiente', uid: uidCita(500) }]);
  return ctx;
}
async function publicar(ctx, citas, aplicados = []) {
  const s = await ctx.como(SALON);
  await s.query('select public.publicar_agenda($1::jsonb)', [JSON.stringify({ instancia: 'pruebas', generacion: String(++ctx.generacion),
    personal: [{ id: 1, uid: UID_ANA, nombre: 'Ana', email: 'ana@equipo.ejemplo.test' }, { id: 2, uid: UID_BEA, nombre: 'Bea', email: 'bea@equipo.ejemplo.test' }], citas, aplicados })]);
  await s.end();
}
const CREAR = `select public.equipo_crear(p_trabajadora_id => $1, p_fecha => $2::date, p_hora => $3::time, p_servicio_ids => array[1],
  p_cliente_id => 0, p_nombre => 'Ficticia', p_apellido => '', p_telefono => '600111222', p_notas => '', p_solicitud => $4::uuid) as r`;
const crear = (c, hora, solicitud, trabajadora = 1) => c.query(CREAR, [trabajadora, FECHA, hora, solicitud]).then(x => x.rows[0].r);
const cambios = async ctx => (await ctx.db.query('select * from public.cambios order by creado')).rows;
const conLimite = (p, ms, txt) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('Tiempo agotado: ' + txt)), ms))]);
const sigueEsperando = async (p, ms = 400) => (await Promise.race([p.then(() => 'terminada', () => 'terminada'), new Promise(r => setTimeout(() => r('esperando'), ms))])) === 'esperando';

test('Sin coordinacion-agendas.sql la migración se detiene y no deja nada a medias (PostgreSQL real)', { skip: omitir }, async () => {
  const ctx = await baseNueva({ coordinacion: false, migrar: false });
  await assert.rejects(ctx.db.query(MIGRACION), e => /dependencias obligatorias/.test(e.message) && /cambios\.cita_uid/.test(e.detail) && /personal\.uid/.test(e.detail));
  await ctx.db.query('rollback');
  const r = (await ctx.db.query(`select (select count(*) from information_schema.columns where table_name = 'cambios' and column_name = 'solicitud')::int as col,
    to_regprocedure('public.equipo_operaciones(integer)') is null as sin_historial`)).rows[0];
  assert.deepEqual(r, { col: 0, sin_historial: true });
});

{
  const coordinacion = true;
  const nombre = ' (con coordinacion-agendas.sql)';
  const skip = omitir;

  test('10 conexiones envían a la vez la MISMA solicitud: una sola cita' + nombre, { skip }, async () => {
    const ctx = await baseNueva({ coordinacion });
    const s = uuid();
    const conexiones = await Promise.all(Array.from({ length: 10 }, () => ctx.como(ANA)));
    const r = await conLimite(Promise.all(conexiones.map(c => crear(c, '11:00', s))), 15000, 'misma solicitud');
    assert.ok(r.every(x => x.ok === true));
    assert.equal(r.filter(x => x.repetida).length, 9);
    assert.equal((await cambios(ctx)).length, 1);
  });

  // Defectos PREVIOS del esquema base que corrige coordinacion-agendas.sql (requisito del despliegue):
  // motivo_ocupado ignora las altas del móvil aún no recogidas y publicar_agenda no tiene bloqueo.
  const previo = false;

  test('6 conexiones, solicitudes distintas, mismo hueco: solo una cita' + nombre, { skip, todo: previo }, async () => {
    const ctx = await baseNueva({ coordinacion });
    const conexiones = await Promise.all([ANA, ANA, ANA, BEA, BEA, BEA].map(u => ctx.como(u)));
    const r = await conLimite(Promise.all(conexiones.map(c => crear(c, '12:00', uuid()))), 15000, 'mismo hueco');
    assert.equal(r.filter(x => x.ok).length, 1);
    assert.ok(r.filter(x => !x.ok).every(x => /otra cita/.test(x.error)));
    assert.equal((await cambios(ctx)).length, 1);
  });

  test('Reintento mientras la primera petición sigue en curso: espera y devuelve la original' + nombre, { skip }, async () => {
    const ctx = await baseNueva({ coordinacion });
    const s = uuid(), a = await ctx.como(ANA), b = await ctx.como(ANA);
    await a.query('begin');
    assert.equal((await crear(a, '13:00', s)).ok, true);
    const reintento = crear(b, '13:00', s);
    assert.ok(await sigueEsperando(reintento), 'el reintento debe esperar al primero');
    await a.query('commit');
    const r = await conLimite(reintento, 10000, 'reintento');
    assert.equal(r.repetida, true);
    assert.equal((await cambios(ctx)).length, 1);
  });

  test('La primera petición falla antes de confirmar: el reintento la crea una vez' + nombre, { skip }, async () => {
    const ctx = await baseNueva({ coordinacion });
    const s = uuid(), a = await ctx.como(ANA), b = await ctx.como(ANA);
    await a.query('begin');
    await crear(a, '14:00', s);
    const reintento = crear(b, '14:00', s);
    assert.ok(await sigueEsperando(reintento));
    await a.query('rollback');
    const r = await conLimite(reintento, 10000, 'reintento tras rollback');
    assert.equal(r.ok, true); assert.notEqual(r.repetida, true);
    assert.equal((await cambios(ctx)).length, 1);
  });

  test('Conexión cortada a mitad de la operación: nada a medias y el reintento crea una' + nombre, { skip }, async () => {
    const ctx = await baseNueva({ coordinacion });
    const s = uuid(), a = await ctx.como(ANA);
    const pid = (await a.query('select pg_backend_pid() as p')).rows[0].p;
    await a.query('begin');
    await crear(a, '15:00', s);
    await ctx.db.query('select pg_terminate_backend($1)', [pid]);
    assert.equal((await cambios(ctx)).length, 0);
    const b = await ctx.como(ANA);
    assert.equal((await crear(b, '15:00', s)).repetida, undefined);
    assert.equal((await crear(b, '15:00', s)).repetida, true);
    assert.equal((await cambios(ctx)).length, 1);
  });

  test('Respuesta perdida tras confirmar: el reintento no duplica y devuelve la misma hora' + nombre, { skip }, async () => {
    const ctx = await baseNueva({ coordinacion });
    const s = uuid(), a = await ctx.como(ANA);
    const r1 = await crear(a, '16:00', s);
    await a.end();
    const r2 = await crear(await ctx.como(ANA), '16:00', s);
    assert.equal(r2.repetida, true); assert.equal(r2.hora, r1.hora); assert.equal(r2.fin, r1.fin);
    assert.equal((await cambios(ctx)).length, 1);
  });

  test('Cancelaciones simultáneas de la misma cita con solicitudes distintas: una sola' + nombre, { skip }, async () => {
    const ctx = await baseNueva({ coordinacion });
    const conexiones = await Promise.all([ANA, ANA, BEA, BEA].map(u => ctx.como(u)));
    const r = await conLimite(Promise.all(conexiones.map(c => c.query(`select public.equipo_cancelar(500, 'prueba', $1::uuid) as r`, [uuid()]).then(x => x.rows[0].r))), 15000, 'cancelar');
    assert.equal(r.filter(x => x.ok).length, 1);
    assert.equal((await cambios(ctx)).filter(c => c.tipo === 'cancelar').length, 1);
  });

  test('Publicaciones del escritorio y altas del móvil a la vez: sin bloqueos mutuos ni pérdidas' + nombre, { skip, todo: previo }, async () => {
    const ctx = await baseNueva({ coordinacion });
    const moviles = await Promise.all([ANA, ANA, BEA, BEA].map(u => ctx.como(u)));
    const trabajos = moviles.map((c, i) => crear(c, ['11:00', '12:00', '13:00', '14:00'][i], uuid(), i < 2 ? 1 : 2));
    for (let i = 0; i < 4; i++) trabajos.push(publicar(ctx, [{ id: 500, trabajadora_id: 1, fecha: FECHA, horas: ['10:00'], servicio_ids: [1], servicios: 'Corte ficticio', cliente_nombre: 'Clienta', estado: 'pendiente', uid: uidCita(500) }]));
    const res = await conLimite(Promise.allSettled(trabajos), 20000, 'carrera escritorio/móvil');
    const fallidos = res.filter(x => x.status === 'rejected');
    // Con coordinacion-agendas.sql, una publicación con generación vieja puede rechazarse (409): es lo esperado
    assert.ok(fallidos.every(x => /instantanea_antigua|otra_instancia/.test(x.reason?.message)), 'FALLOS: ' + fallidos.map(x => x.reason?.message).join(' | '));
    assert.equal((await cambios(ctx)).filter(c => c.tipo === 'crear').length, 4);
    // Marcar como aplicado en paralelo a una nueva alta: cada estado se calcula sin interferencias
    const lista = await cambios(ctx);
    await Promise.all([
      publicar(ctx, [], lista.map(c => ({ id: c.id, resultado: JSON.stringify({ v: 2, estado: 'rechazada' }) }))),
      crear(await ctx.como(ANA), '17:00', uuid()),
    ]);
    const final = await cambios(ctx);
    assert.equal(final.filter(c => c.estado_sync === 'rechazada').length, 4);
    assert.equal(final.filter(c => !c.aplicado).length, 1);
  });

  test('Renumeración del salón y movimiento con la agenda vieja a la vez: nunca se toca otra cita', { skip }, async () => {
    const ctx = await baseNueva({ coordinacion });
    const MOVER = `select public.equipo_mover(p_cita_id => 500, p_trabajadora_id => 1, p_fecha => $1::date, p_hora => '12:00'::time,
      p_solicitud => $2::uuid, p_cita_uid => $3::uuid) as r`;
    for (let i = 0; i < 6; i++) {
      const moviles = await Promise.all([ANA, ANA, BEA].map(u => ctx.como(u)));
      const otra = 'eeeeeeee-0000-4000-8000-' + String(i).padStart(12, '0');
      const res = await conLimite(Promise.allSettled([
        ...moviles.map(c => c.query(MOVER, [FECHA, uuid(), uidCita(500)]).then(x => x.rows[0].r)),
        // el salón publica: la cita vista pasa a 900 y el 500 es otra cita
        publicar(ctx, [{ id: 900, uid: uidCita(500), trabajadora_id: 1, fecha: FECHA, horas: ['10:00'], servicio_ids: [1], servicios: 'Corte ficticio', cliente_nombre: 'Clienta', estado: 'pendiente' },
                       { id: 500, uid: otra, trabajadora_id: 1, fecha: FECHA, horas: ['16:00'], servicio_ids: [1], servicios: 'Corte ficticio', cliente_nombre: 'Otra', estado: 'pendiente' }]),
      ]), 20000, 'renumerar y mover');
      assert.ok(res.every(x => x.status === 'fulfilled'), res.filter(x => x.status === 'rejected').map(x => x.reason?.message).join(' | '));
      for (const c of await cambios(ctx)) assert.equal(c.cita_uid, uidCita(500), 'ningún cambio queda ligado a la otra cita');
      // vuelve al estado inicial para la siguiente vuelta
      await publicar(ctx, [{ id: 500, trabajadora_id: 1, fecha: FECHA, horas: ['10:00'], servicio_ids: [1], servicios: 'Corte ficticio', cliente_nombre: 'Clienta', estado: 'pendiente', uid: uidCita(500) }],
        (await cambios(ctx)).map(c => ({ id: c.id, resultado: '' })));
    }
  });

  test('Historial aislado aunque las dos trabajadoras consulten y escriban a la vez' + nombre, { skip }, async () => {
    const ctx = await baseNueva({ coordinacion });
    const [a1, a2, b1, b2] = await Promise.all([ANA, ANA, BEA, BEA].map(u => ctx.como(u)));
    await Promise.all([crear(a1, '11:00', uuid()), crear(b1, '12:00', uuid(), 2)]);
    const [ha, hb] = await Promise.all([a2, b2].map(c => c.query('select public.equipo_operaciones(31) as r').then(x => x.rows[0].r)));
    assert.deepEqual(ha.map(o => o.hora), ['11:00']);
    assert.deepEqual(hb.map(o => o.hora), ['12:00']);
    for (const c of [a2, b2]) await assert.rejects(c.query(`select * from public.equipo_solicitud_previa($1::uuid, 'crear', null)`, [uuid()]), /permission denied/);
  });

  test('Reversión: se deshace la migración, el móvil antiguo sigue funcionando y se puede volver a aplicar' + nombre, { skip }, async () => {
    const ctx = await baseNueva({ coordinacion });
    const a = await ctx.como(ANA);
    await crear(a, '11:00', uuid());
    await ctx.db.query(REVERTIR);
    await ctx.db.query(REVERTIR);
    await assert.rejects(crear(a, '12:00', uuid()), /does not exist|no existe/);
    const antigua = await a.query(`select public.equipo_crear(1, '${FECHA}'::date, '12:00'::time, array[1], 0, 'Ficticia', '', '600111222', '') as r`);
    assert.equal(antigua.rows[0].r.ok, true);
    const agenda = (await a.query(`select public.agenda_equipo('${FECHA}'::date, '${FECHA}'::date) as r`)).rows[0].r;
    assert.equal(agenda.contrato, undefined);
    const lista = await cambios(ctx);
    await publicar(ctx, [], lista.map(c => ({ id: c.id, resultado: 'texto' })));   // sin disparador: comportamiento antiguo
    assert.equal((await cambios(ctx)).length, 2);
    await ctx.db.query(MIGRACION);
    assert.equal((await crear(a, '13:00', uuid())).ok, true);
  });
}
