// Pruebas de la migración «contrato de sincronización 2» en un PostgreSQL local desechable (PGlite, WASM).
// Datos 100 % ficticios. No usa la red ni Supabase. No modifica ningún proyecto real.
//
// Uso (PowerShell):
//   $env:PGLITE_MODULE = 'C:\ruta\node_modules\@electric-sql\pglite\dist\index.js'
//   $env:ESQUEMA_SQL   = 'C:\ruta\app-del-salon\supabase\esquema.sql'
//   $env:COORDINACION_SQL = 'C:\ruta\coordinacion-agendas.sql'   # opcional: repite todo con esa migración
//   node --test _supabase/pruebas/contrato-sincronizacion.test.mjs
// Sin PGLITE_MODULE o ESQUEMA_SQL las pruebas se OMITEN (no se dan por superadas).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const MIGRACION = fs.readFileSync(path.join(aqui, '..', '2026-12-11-equipo-contrato-sincronizacion.sql'), 'utf8');
const { PGLITE_MODULE, ESQUEMA_SQL, COORDINACION_SQL } = process.env;
const omitir = !PGLITE_MODULE || !ESQUEMA_SQL ? 'Faltan PGLITE_MODULE o ESQUEMA_SQL: pruebas SQL omitidas' : false;

const SALON = '00000000-0000-4000-8000-000000000001';
const ANA   = '00000000-0000-4000-8000-000000000002';
const BEA   = '00000000-0000-4000-8000-000000000003';
const NADIE = '00000000-0000-4000-8000-000000000004';

async function preparar({ coordinacion }) {
  const { PGlite } = await import(pathToFileURL(PGLITE_MODULE).href);
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role supabase_auth_admin nologin;
    create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;
    insert into auth.users values
      ('${SALON}', 'salon@ejemplo.test', now()),
      ('${ANA}',   'ana@equipo.ejemplo.test', now()),
      ('${BEA}',   'bea@equipo.ejemplo.test', now()),
      ('${NADIE}', 'nadie@ejemplo.test', now());`);
  await db.exec(fs.readFileSync(ESQUEMA_SQL, 'utf8'));
  if (coordinacion) await db.exec(fs.readFileSync(COORDINACION_SQL, 'utf8'));
  await db.exec(`
    insert into public.salon_usuarios values ('${SALON}');
    insert into public.horario (dia, abierto, apertura, cierre) select d, true, '09:00', '20:00' from generate_series(0, 6) d;
    insert into public.servicios_equipo (id, nombre, seccion, duracion, orden) values (1, 'Corte ficticio', 'Peluquería', 30, 1), (2, 'Tinte ficticio', 'Peluquería', 60, 2);`);
  const ctx = { db, generacion: 0 };
  await publicar(ctx, { citas: [cita(500, 1, '10:00')] });
  return ctx;
}

// Fecha ficticia siempre futura (dentro del año que permiten las funciones)
const FECHA = (() => { const d = new Date(); d.setDate(d.getDate() + 10); return d.toISOString().slice(0, 10); })();
const cita = (id, trabajadora, hora, extra = {}) => ({ id, trabajadora_id: trabajadora, fecha: FECHA, horas: [hora], servicio_ids: [1], servicios: 'Corte ficticio',
  cliente_nombre: 'Clienta' + id, cliente_apellido: 'Prueba', cliente_telefono: '600000000', estado: 'pendiente', origen: 'manual', web_id: '', ...extra });

async function como(ctx, uid, sql, params = []) {
  await ctx.db.exec(`select set_config('request.jwt.claim.sub', '${uid}', false); set role authenticated;`);
  try { return (await ctx.db.query(sql, params)).rows; }
  finally { await ctx.db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`); }
}
const uno = async (ctx, uid, sql, params) => Object.values((await como(ctx, uid, sql, params))[0])[0];

async function publicar(ctx, { citas, aplicados = [] }) {
  const p = { instancia: 'pruebas', generacion: String(++ctx.generacion),
    personal: [{ id: 1, nombre: 'Ana', email: 'ana@equipo.ejemplo.test' }, { id: 2, nombre: 'Bea', email: 'bea@equipo.ejemplo.test' }],
    citas, aplicados };
  await como(ctx, SALON, 'select public.publicar_agenda($1::jsonb)', [JSON.stringify(p)]);
}

const crear = (ctx, uid, hora, solicitud, trabajadora = 1) => uno(ctx, uid,
  `select public.equipo_crear(p_trabajadora_id => ${trabajadora}, p_fecha => '${FECHA}'::date, p_hora => '${hora}'::time,
     p_servicio_ids => array[1], p_cliente_id => 0, p_nombre => 'Ficticia', p_apellido => 'Prueba', p_telefono => '600111222',
     p_notas => ''${solicitud === undefined ? '' : `, p_solicitud => ${solicitud === null ? 'null' : `'${solicitud}'`}::uuid`})`);
const cambios = async ctx => (await ctx.db.query('select * from public.cambios order by creado, id')).rows;
const operaciones = (ctx, uid) => uno(ctx, uid, 'select public.equipo_operaciones(14)');

for (const coordinacion of [false, true]) {
  const nombre = coordinacion ? ' (con coordinacion-agendas.sql)' : ' (esquema base)';
  const omitirEste = omitir || (coordinacion && !COORDINACION_SQL ? 'Falta COORDINACION_SQL: escenario omitido' : false);

  test('Migración se aplica y se puede repetir' + nombre, { skip: omitirEste }, async () => {
    const ctx = await preparar({ coordinacion });
    await ctx.db.exec(MIGRACION);
    await ctx.db.exec(MIGRACION);
    const d = await uno(ctx, ANA, `select public.agenda_equipo('${FECHA}'::date, '${FECHA}'::date)`);
    assert.equal(d.contrato, 2);
    assert.deepEqual(d.resultados, []);
  });

  test('Firmas antiguas siguen funcionando sin solicitud (compatibilidad)' + nombre, { skip: omitirEste }, async () => {
    const ctx = await preparar({ coordinacion });
    await ctx.db.exec(MIGRACION);
    const r = await crear(ctx, ANA, '11:00');
    assert.equal(r.ok, true);
    const [c] = await cambios(ctx);
    assert.equal(c.solicitud, null);
    assert.equal(c.estado_sync, null);
    const m = await uno(ctx, ANA, `select public.equipo_mover(p_cita_id => 500, p_trabajadora_id => 1, p_fecha => '${FECHA}'::date, p_hora => '12:00'::time)`);
    assert.equal(m.ok, true);
  });

  test('Solicitud repetida no duplica la cita y devuelve el resultado original' + nombre, { skip: omitirEste }, async () => {
    const ctx = await preparar({ coordinacion });
    await ctx.db.exec(MIGRACION);
    const s = 'aaaaaaaa-0000-4000-8000-000000000001';
    const r1 = await crear(ctx, ANA, '11:00', s);
    const r2 = await crear(ctx, ANA, '11:00', s);
    assert.equal(r1.ok, true); assert.equal(r1.solicitud, s);
    assert.equal(r2.ok, true); assert.equal(r2.repetida, true); assert.equal(r2.hora, '11:00'); assert.equal(r2.fin, '11:30');
    const lista = await cambios(ctx);
    assert.equal(lista.length, 1);
    assert.equal(lista[0].solicitud, s);
    // La variable de sesión no queda puesta para inserciones posteriores
    await crear(ctx, ANA, '13:00');
    assert.equal((await cambios(ctx))[1].solicitud, null);
  });

  test('Solicitud ajena o de otro tipo se rechaza sin revelar datos' + nombre, { skip: omitirEste }, async () => {
    const ctx = await preparar({ coordinacion });
    await ctx.db.exec(MIGRACION);
    const s = 'aaaaaaaa-0000-4000-8000-000000000002';
    assert.equal((await crear(ctx, ANA, '11:00', s)).ok, true);
    const ajena = await crear(ctx, BEA, '11:00', s, 2);
    assert.equal(ajena.ok, false);
    assert.ok(!JSON.stringify(ajena).includes('Ficticia'));
    const otroTipo = await uno(ctx, ANA, `select public.equipo_cancelar(p_cita_id => 500, p_motivo => '', p_solicitud => '${s}'::uuid)`);
    assert.equal(otroTipo.ok, false);
    assert.equal((await crear(ctx, ANA, '12:00', null)).ok, false);
    assert.equal((await cambios(ctx)).length, 1);
  });

  test('Mover y cancelar idempotentes' + nombre, { skip: omitirEste }, async () => {
    const ctx = await preparar({ coordinacion });
    await ctx.db.exec(MIGRACION);
    const sm = 'bbbbbbbb-0000-4000-8000-000000000001', sc = 'bbbbbbbb-0000-4000-8000-000000000002';
    const mover = () => uno(ctx, ANA, `select public.equipo_mover(p_cita_id => 500, p_trabajadora_id => 1, p_fecha => '${FECHA}'::date, p_hora => '12:00'::time, p_solicitud => '${sm}'::uuid)`);
    assert.equal((await mover()).ok, true);
    assert.equal((await mover()).repetida, true);
    const cancelar = () => uno(ctx, ANA, `select public.equipo_cancelar(p_cita_id => 500, p_motivo => 'prueba', p_solicitud => '${sc}'::uuid)`);
    assert.equal((await cancelar()).ok, true);
    assert.equal((await cancelar()).repetida, true);
    const tipos = (await cambios(ctx)).map(c => c.tipo);
    assert.deepEqual(tipos, ['mover', 'cancelar']);
  });

  test('Estados: resultado vacío, contrato 2 y textos antiguos' + nombre, { skip: omitirEste }, async () => {
    const ctx = await preparar({ coordinacion });
    await ctx.db.exec(MIGRACION);
    for (const [hora, s] of [['11:00', 1], ['12:00', 2], ['13:00', 3], ['14:00', 4], ['15:00', 5], ['16:00', 6], ['17:00', 7]])
      assert.equal((await crear(ctx, ANA, hora, `cccccccc-0000-4000-8000-00000000000${s}`)).ok, true);
    const lista = await cambios(ctx);
    const id = h => lista.find(c => c.horas[0].startsWith(h)).id;
    const v2 = (estado, mensaje = '') => JSON.stringify({ v: 2, estado, mensaje });
    // La app conserva 11:00 (bien), 12:00 (conflicto v2), 14:00 (texto antiguo), 15:00 («rechazada» pero conservada)
    const conservadas = ['11:00', '12:00', '14:00', '15:00'].map((h, i) => cita(600 + i, 1, h, { web_id: id(h), origen: 'movil' }));
    await publicar(ctx, { citas: [cita(500, 1, '10:00'), ...conservadas], aplicados: [
      { id: id('11:00'), resultado: '' },
      { id: id('12:00'), resultado: v2('conflicto', 'Coincide con una ausencia: revisar\ncon Ana') },
      { id: id('13:00'), resultado: v2('rechazada', 'La trabajadora no trabaja ese día') },
      { id: id('14:00'), resultado: 'Solapa con otra cita' },
      { id: id('15:00'), resultado: v2('rechazada') },
      { id: id('16:00'), resultado: 'Error antiguo sin más datos' },
      { id: id('17:00'), resultado: '{"v":2,"estado":"borrada"}' },
    ] });
    const estados = Object.fromEntries((await cambios(ctx)).map(c => [c.horas[0].slice(0, 5), [c.estado_sync, c.mensaje_sync]]));
    assert.deepEqual(estados['11:00'], ['sincronizada', '']);
    assert.deepEqual(estados['12:00'], ['conflicto', 'Coincide con una ausencia: revisar con Ana']);
    assert.deepEqual(estados['13:00'], ['rechazada', 'La trabajadora no trabaja ese día']);
    assert.equal(estados['14:00'][0], 'conflicto');      // texto antiguo + cita conservada: nunca «rechazada»
    assert.equal(estados['15:00'][0], 'conflicto');      // «rechazada» pero la cita sigue en la agenda
    assert.deepEqual(estados['16:00'], ['indeterminada', '']);   // texto antiguo sin pruebas: sin confirmar
    assert.equal(estados['17:00'][0], 'indeterminada');  // estado desconocido: no se inventa
    const ops = await operaciones(ctx, ANA);
    const porHora = Object.fromEntries(ops.map(o => [o.hora, o]));
    assert.equal(porHora['11:00'].revisar, false);
    assert.equal(porHora['12:00'].revisar, true);
    assert.equal(porHora['13:00'].revisar, false);
    assert.equal(porHora['16:00'].revisar, true);
    assert.ok(!JSON.stringify(ops).includes('600111222'), 'el historial no incluye teléfonos');
    assert.ok(!JSON.stringify(ops).includes('Error antiguo'), 'el texto técnico antiguo no se muestra');
  });

  test('Pendiente hasta que la app lo aplica; reenviar el resultado lo recalcula' + nombre, { skip: omitirEste }, async () => {
    const ctx = await preparar({ coordinacion });
    await ctx.db.exec(MIGRACION);
    await crear(ctx, ANA, '11:00', 'dddddddd-0000-4000-8000-000000000001');
    let [op] = await operaciones(ctx, ANA);
    assert.equal(op.estado, 'pendiente'); assert.equal(op.revisar, false);
    const [c] = await cambios(ctx);
    await publicar(ctx, { citas: [cita(500, 1, '10:00')], aplicados: [{ id: c.id, resultado: 'texto antiguo' }] });
    [op] = await operaciones(ctx, ANA);
    assert.equal(op.estado, 'indeterminada');
    await publicar(ctx, { citas: [cita(500, 1, '10:00'), cita(700, 1, '11:00', { web_id: c.id })],
      aplicados: [{ id: c.id, resultado: JSON.stringify({ v: 2, estado: 'sincronizada' }) }] });
    [op] = await operaciones(ctx, ANA);
    assert.equal(op.estado, 'sincronizada');
  });

  test('Migración clasifica los cambios ya aplicados antes de ella' + nombre, { skip: omitirEste }, async () => {
    const ctx = await preparar({ coordinacion });
    await crear(ctx, ANA, '11:00');
    await crear(ctx, ANA, '12:00');
    const [a, b] = await cambios(ctx);
    await publicar(ctx, { citas: [cita(500, 1, '10:00'), cita(800, 1, '11:00', { web_id: a.id })],
      aplicados: [{ id: a.id, resultado: 'aviso antiguo' }, { id: b.id, resultado: '' }] });
    await ctx.db.exec(MIGRACION);
    const est = Object.fromEntries((await cambios(ctx)).map(c => [c.horas[0].slice(0, 5), c.estado_sync]));
    assert.deepEqual(est, { '11:00': 'conflicto', '12:00': 'sincronizada' });
  });

  test('Historial: cada trabajadora solo ve lo suyo; el salón ve todo; sin acceso falla' + nombre, { skip: omitirEste }, async () => {
    const ctx = await preparar({ coordinacion });
    await ctx.db.exec(MIGRACION);
    await crear(ctx, ANA, '11:00', 'eeeeeeee-0000-4000-8000-000000000001');
    await crear(ctx, BEA, '12:00', 'eeeeeeee-0000-4000-8000-000000000002', 2);
    const deAna = await operaciones(ctx, ANA), deBea = await operaciones(ctx, BEA), delSalon = await operaciones(ctx, SALON);
    assert.deepEqual(deAna.map(o => o.hora), ['11:00']);
    assert.deepEqual(deBea.map(o => o.hora), ['12:00']);
    assert.equal(deAna[0].autor, null);
    assert.equal(delSalon.length, 2);
    assert.deepEqual(delSalon.map(o => o.autor).sort(), ['Ana', 'Bea']);
    const agendaAna = await uno(ctx, ANA, `select public.agenda_equipo('${FECHA}'::date, '${FECHA}'::date)`);
    assert.deepEqual(agendaAna.resultados.map(o => o.hora), ['11:00']);
    await assert.rejects(() => operaciones(ctx, NADIE), /no tiene acceso/);
  });

  test('Sin regresiones: enlace de confirmación de la clienta y reservas del escritorio' + nombre, { skip: omitirEste }, async () => {
    const ctx = await preparar({ coordinacion });
    await ctx.db.exec(MIGRACION);
    await ctx.db.exec(`insert into public.confirmaciones (token, cita_id) values ('token-ficticio-0123456789abcdef', 500)`);
    await ctx.db.exec('set role anon');
    let r;
    try { r = (await ctx.db.query(`select public.responder_confirmacion('token-ficticio-0123456789abcdef', 'confirmar') as r`)).rows[0].r; }
    finally { await ctx.db.exec('reset role'); }
    assert.equal(r.ok, true);
    const [c] = await cambios(ctx);
    assert.equal(c.tipo, 'confirmar'); assert.equal(c.solicitud, null); assert.equal(c.estado_sync, null);
    const salon = await operaciones(ctx, SALON);
    assert.equal(salon[0].tipo, 'confirmar');
    assert.deepEqual(await operaciones(ctx, ANA), [], 'una trabajadora no ve las respuestas de las clientas');
    if (coordinacion) {
      const op = '99999999-0000-4000-8000-000000000001';
      const reservar = () => uno(ctx, SALON, `select public.escritorio_reservar('${op}'::uuid, 0, null, 1, '${FECHA}'::date, array['15:00'::time], array[1], 'Ficticia', '', '600000000', 0, '')`);
      assert.equal((await reservar()).ok, true);
      assert.equal((await reservar()).ok, true);
      assert.equal((await cambios(ctx)).filter(x => x.autor_nombre === 'Escritorio').length, 1);
      assert.ok(!(await operaciones(ctx, SALON)).some(o => o.autor === 'Escritorio'), 'el historial del móvil no mezcla las reservas del escritorio');
    }
    assert.ok(!/reservar_cita|public\.reservas\b/.test(MIGRACION), 'la migración no toca las reservas de la web');
  });

  test('Contrato v2: mensaje saneado y limitado; formatos raros no inventan estados' + nombre, { skip: omitirEste }, async () => {
    const ctx = await preparar({ coordinacion });
    await ctx.db.exec(MIGRACION);
    const horas = ['11:00', '12:00', '13:00', '14:00', '15:00', '16:00'];
    for (const h of horas) await crear(ctx, ANA, h, crypto.randomUUID());
    const lista = await cambios(ctx);
    const id = h => lista.find(c => c.horas[0].startsWith(h)).id;
    await publicar(ctx, { citas: [cita(500, 1, '10:00')], aplicados: [
      { id: id('11:00'), resultado: JSON.stringify({ v: 2, estado: 'rechazada', mensaje: 'x'.repeat(500) }) },
      { id: id('12:00'), resultado: JSON.stringify({ v: 2, estado: 'rechazada', mensaje: 'línea\r\n\tdos\u0007' }) },
      { id: id('16:00'), resultado: JSON.stringify({ v: 2, estado: 'rechazada', mensaje: 'con \u0000 nulo' }) },
      { id: id('13:00'), resultado: JSON.stringify([{ v: 2, estado: 'rechazada' }]) },
      { id: id('14:00'), resultado: JSON.stringify({ v: 3, estado: 'rechazada' }) },
      { id: id('15:00'), resultado: JSON.stringify({ v: 2, estado: 'rechazada', mensaje: '<img src=x onerror=alert(1)>' }) },
    ] });
    const est = Object.fromEntries((await cambios(ctx)).map(c => [c.horas[0].slice(0, 5), c]));
    assert.equal(est['11:00'].mensaje_sync.length, 200);
    assert.equal(est['12:00'].mensaje_sync, 'línea dos');
    assert.equal(est['16:00'].estado_sync, 'indeterminada', 'jsonb no admite \\u0000: se trata como texto antiguo (nunca «rechazada»)');
    assert.equal(est['13:00'].estado_sync, 'indeterminada');
    assert.equal(est['14:00'].estado_sync, 'indeterminada', 'una versión futura del formato no se interpreta a ciegas');
    assert.equal(est['15:00'].mensaje_sync, '<img src=x onerror=alert(1)>', 'se guarda como texto: el móvil lo escapa al mostrarlo');
  });

  test('Contrato v2: mover y cancelar conservados nunca salen como rechazados' + nombre, { skip: omitirEste }, async () => {
    const ctx = await preparar({ coordinacion });
    await ctx.db.exec(MIGRACION);
    await uno(ctx, ANA, `select public.equipo_mover(p_cita_id => 500, p_trabajadora_id => 1, p_fecha => '${FECHA}'::date, p_hora => '12:00'::time, p_solicitud => '${crypto.randomUUID()}'::uuid)`);
    let [m] = await cambios(ctx);
    // El escritorio aplica el cambio de hora pero lo marca «rechazada» por error
    await publicar(ctx, { citas: [cita(500, 1, '12:00')], aplicados: [{ id: m.id, resultado: JSON.stringify({ v: 2, estado: 'rechazada' }) }] });
    [m] = await cambios(ctx);
    assert.equal(m.estado_sync, 'conflicto');
    await uno(ctx, ANA, `select public.equipo_cancelar(p_cita_id => 500, p_motivo => '', p_solicitud => '${crypto.randomUUID()}'::uuid)`);
    const c = (await cambios(ctx)).find(x => x.tipo === 'cancelar');
    await publicar(ctx, { citas: [cita(500, 1, '12:00', { estado: 'cancelada' })], aplicados: [{ id: c.id, resultado: 'Cancelada con aviso' }] });
    assert.equal((await cambios(ctx)).find(x => x.tipo === 'cancelar').estado_sync, 'conflicto');
    // Rechazo real: la cita sigue sin cancelar
    await uno(ctx, ANA, `select public.equipo_cancelar(p_cita_id => 500, p_motivo => '', p_solicitud => '${crypto.randomUUID()}'::uuid)`).catch(() => {});
  });

  test('Historial: ventana de días acotada, máximo 50 y nada fuera de plazo' + nombre, { skip: omitirEste }, async () => {
    const ctx = await preparar({ coordinacion });
    await ctx.db.exec(MIGRACION);
    await ctx.db.exec(`insert into public.cambios (autor_id, autor_nombre, tipo, fecha, horas, creado)
      select 1, 'Ana', 'crear', '${FECHA}', array['11:00'::time], now() - (g || ' hours')::interval from generate_series(1, 60) g;
      insert into public.cambios (autor_id, autor_nombre, tipo, fecha, horas, creado) values (1, 'Ana', 'crear', '${FECHA}', array['11:00'::time], now() - interval '40 days');`);
    assert.equal((await uno(ctx, ANA, 'select public.equipo_operaciones(31)')).length, 50);
    assert.equal((await uno(ctx, ANA, 'select public.equipo_operaciones(0)')).length, 23, 'p_dias < 1 se trata como 1 día');
    assert.equal((await uno(ctx, ANA, 'select public.equipo_operaciones(null)')).length, 50);
    const todo = await uno(ctx, ANA, 'select public.equipo_operaciones(1000)');
    assert.ok(todo.every(o => Date.now() - Date.parse(o.creado) <= 31 * 864e5 + 60000), 'nunca más de 31 días');
  });

  test('Compatibilidad: escritorio con formato 2 antes de migrar el servidor' + nombre, { skip: omitirEste }, async () => {
    const ctx = await preparar({ coordinacion });
    await crear(ctx, ANA, '11:00');
    await crear(ctx, ANA, '12:00');
    const [a, b] = await cambios(ctx);
    // Sin migrar, el formato 2 queda como texto; al migrar se interpreta correctamente
    await publicar(ctx, { citas: [cita(500, 1, '10:00'), cita(800, 1, '11:00', { web_id: a.id })], aplicados: [
      { id: a.id, resultado: JSON.stringify({ v: 2, estado: 'conflicto', mensaje: 'Revisar' }) },
      { id: b.id, resultado: JSON.stringify({ v: 2, estado: 'rechazada' }) }] });
    await ctx.db.exec(MIGRACION);
    const est = Object.fromEntries((await cambios(ctx)).map(c => [c.horas[0].slice(0, 5), [c.estado_sync, c.mensaje_sync]]));
    assert.deepEqual(est, { '11:00': ['conflicto', 'Revisar'], '12:00': ['rechazada', ''] });
  });

  test('Riesgo conocido: cambiar el email de Auth no debe dar acceso al historial de otra trabajadora' + nombre,
    { skip: omitirEste, todo: 'Pendiente de la vinculación segura por auth.users.id que prepara el escritorio' }, async () => {
    const ctx = await preparar({ coordinacion });
    await ctx.db.exec(MIGRACION);
    await crear(ctx, BEA, '12:00', crypto.randomUUID(), 2);
    // Simula un cambio de email sin confirmación (configuración de Auth insegura) hacia el de Bea
    await ctx.db.exec(`update auth.users set email = 'bea@equipo.ejemplo.test' where id = '${ANA}'; update auth.users set email = 'antigua@ejemplo.test' where id = '${BEA}';`);
    assert.deepEqual(await operaciones(ctx, ANA), []);
  });

  test('Permisos: trabajadora no lee tablas ni publica; anónimo no ejecuta nada nuevo' + nombre, { skip: omitirEste }, async () => {
    const ctx = await preparar({ coordinacion });
    await ctx.db.exec(MIGRACION);
    await crear(ctx, ANA, '11:00', 'ffffffff-0000-4000-8000-000000000001');
    assert.deepEqual(await como(ctx, ANA, 'select * from public.cambios'), []);
    await assert.rejects(() => como(ctx, ANA, `update public.cambios set estado_sync = 'sincronizada'`).then(r => { if (!r.length) throw Error('sin filas'); }));
    await assert.rejects(() => como(ctx, ANA, `select public.publicar_agenda('{}'::jsonb)`), /no es del salón/);
    await assert.rejects(() => como(ctx, ANA, `insert into public.salon_usuarios values ('${ANA}')`));
    await assert.rejects(() => como(ctx, ANA, `select public.interpretar_resultado(c) from public.cambios c`), /permission denied|permiso/);
    await ctx.db.exec('set role anon');
    try {
      for (const sql of ['select public.equipo_operaciones(14)', `select public.agenda_equipo(current_date, current_date)`,
                         `select public.equipo_cancelar(500, '', 'ffffffff-0000-4000-8000-000000000009'::uuid)`])
        await assert.rejects(() => ctx.db.query(sql), /permission denied|permiso/, sql);
    } finally { await ctx.db.exec('reset role'); }
  });
}
