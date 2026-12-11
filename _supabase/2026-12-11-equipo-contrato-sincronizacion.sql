-- ════════════════════════════════════════════════════════════════════
--  Equipo (móvil) · Contrato de sincronización 2 e idempotencia de operaciones
--
--  PREPARADA, NO APLICADA. No ejecutar en producción sin validarla antes en un proyecto de pruebas
--  (ver _supabase/CONTRATO-SINCRONIZACION.md). Se puede volver a ejecutar: todo es «if not exists» /
--  «create or replace».
--
--  Requisitos: esquema.sql de la app del salón ya aplicado. Es compatible con y sin
--  coordinacion-agendas.sql (rama fix/agenda-concurrencia-escritorio): si se aplica esa migración,
--  hazlo ANTES que esta. Esta migración NO redefine equipo_crear/equipo_mover/equipo_cancelar ni
--  publicar_agenda: añade sobrecargas que delegan en ellas, de modo que sus validaciones y bloqueos
--  (incluido el bloqueo global 781342,1 de la coordinación) se conservan tal cual.
--
--  Qué añade:
--   1. Estados explícitos de cada cambio del móvil: pendiente, sincronizada, conflicto (guardada con
--      conflicto), rechazada e indeterminada. Un resultado no vacío ya NO significa «rechazada».
--   2. Clave de idempotencia (solicitud) para crear, mover y cancelar desde el móvil: repetir la misma
--      petición (respuesta perdida, doble pulsación, reintento) devuelve el resultado original.
--   3. Historial de operaciones (equipo_operaciones): cada trabajadora ve solo las suyas; el usuario
--      del salón ve todas las del móvil.
--   4. agenda_equipo devuelve además «contrato» (2) y «resultados» (historial reciente).
-- ════════════════════════════════════════════════════════════════════
begin;

-- ── 0. Requisito: coordinacion-agendas.sql (o equivalente) ──
-- Sin esa corrección, motivo_ocupado no ve las altas del móvil aún no recogidas por el escritorio y dos
-- trabajadoras pueden dar la misma hora (comprobado en PostgreSQL local, también sin concurrencia).
-- Solo avisa: no bloquea por si producción tiene una corrección equivalente escrita de otra forma.
do $$
begin
  if position('p_ignorar_cita is null' in pg_get_functiondef('public.motivo_ocupado(integer, date, time[], integer)'::regprocedure)) = 0 then
    raise warning 'motivo_ocupado sin la corrección de coordinacion-agendas.sql: las altas simultáneas del móvil pueden solaparse. Aplica esa migración antes que esta.';
  end if;
  if position('781342' in pg_get_functiondef('public.publicar_agenda(jsonb)'::regprocedure)) = 0 then
    raise warning 'publicar_agenda sin bloqueo global (coordinacion-agendas.sql): dos escritorios publicando a la vez pueden chocar.';
  end if;
end $$;

-- ── 1. Columnas nuevas de cambios ──
alter table public.cambios add column if not exists solicitud    uuid;
alter table public.cambios add column if not exists estado_sync  text;
alter table public.cambios add column if not exists mensaje_sync text not null default '';
alter table public.cambios drop constraint if exists cambios_estado_sync_check;
alter table public.cambios add constraint cambios_estado_sync_check
  check (estado_sync is null or estado_sync in ('sincronizada', 'conflicto', 'rechazada', 'indeterminada'));
create unique index if not exists cambios_solicitud on public.cambios (solicitud) where solicitud is not null;
create index if not exists cambios_autor_creado on public.cambios (autor_id, creado desc);
create index if not exists cambios_creado on public.cambios (creado desc);

-- ── 2. ¿Sigue el cambio reflejado en la agenda publicada por la app? ──
-- Prueba objetiva de que la app CONSERVÓ el cambio (aunque lo marcase con un aviso). Se evalúa en la
-- misma transacción de publicar_agenda, que inserta la agenda nueva antes de marcar los aplicados.
create or replace function public.cambio_conservado(c public.cambios) returns boolean
language sql stable security definer set search_path = public as $$
  select case c.tipo
    when 'crear'     then exists (select 1 from public.agenda a where a.web_id = c.id::text)
    when 'mover'     then exists (select 1 from public.agenda a where a.id = c.cita_id and a.trabajadora_id = c.trabajadora_id
                                                                 and a.fecha = c.fecha and a.horas = c.horas)
    when 'cancelar'  then exists (select 1 from public.agenda a where a.id = c.cita_id and a.estado = 'cancelada')
    when 'confirmar' then exists (select 1 from public.agenda a where a.id = c.cita_id and a.estado = 'confirmada')
    else false
  end;
$$;

-- ── 3. Interpretación del resultado que escribe la app del salón ──
--   ''                                              → sincronizada
--   '{"v":2,"estado":"sincronizada|conflicto|rechazada","mensaje":"…"}' → ese estado (contrato 2)
--   cualquier otro texto (apps antiguas)            → conflicto si el cambio sigue en la agenda,
--                                                     indeterminada si no hay pruebas
--   «rechazada» con el cambio conservado en la agenda → conflicto (nunca se muestra como rechazada
--                                                     una cita que realmente se ha conservado)
create or replace function public.interpretar_resultado(c public.cambios, out estado text, out mensaje text)
language plpgsql stable security definer set search_path = public as $$
declare
  j jsonb;
begin
  mensaje := '';
  if coalesce(c.resultado, '') = '' then estado := 'sincronizada'; return; end if;
  begin
    j := c.resultado::jsonb;
  exception when others then
    j := null;
  end;
  if j is not null and jsonb_typeof(j) = 'object' and j ->> 'v' = '2'
     and j ->> 'estado' in ('sincronizada', 'conflicto', 'rechazada') then
    estado  := j ->> 'estado';
    mensaje := left(btrim(regexp_replace(coalesce(j ->> 'mensaje', ''), '[[:cntrl:]]+', ' ', 'g')), 200);
  end if;
  if estado is null then
    estado := case when public.cambio_conservado(c) then 'conflicto' else 'indeterminada' end;
  elsif estado = 'rechazada' and public.cambio_conservado(c) then
    estado := 'conflicto';
  end if;
end $$;

-- ── 4. Disparador: calcula el estado al marcar un cambio como aplicado y guarda la solicitud ──
create or replace function public.cambios_estado_sync() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_solicitud text;
begin
  if tg_op = 'INSERT' then
    -- Solo la ponen las sobrecargas idempotentes de esta migración (set_config local a la transacción)
    v_solicitud := nullif(current_setting('equipo.solicitud', true), '');
    if new.solicitud is null and v_solicitud is not null then new.solicitud := v_solicitud::uuid; end if;
  end if;
  if new.aplicado and (tg_op = 'INSERT' or old.aplicado is distinct from new.aplicado
                       or old.resultado is distinct from new.resultado) then
    select r.estado, r.mensaje into new.estado_sync, new.mensaje_sync from public.interpretar_resultado(new) r;
  elsif not new.aplicado then
    new.estado_sync := null;
    new.mensaje_sync := '';
  end if;
  return new;
end $$;
drop trigger if exists cambios_estado_sync on public.cambios;
create trigger cambios_estado_sync before insert or update on public.cambios
  for each row execute function public.cambios_estado_sync();

-- Cambios ya aplicados antes de esta migración (no dispara el recálculo: no cambian aplicado ni resultado)
update public.cambios c
   set (estado_sync, mensaje_sync) = (select r.estado, r.mensaje from public.interpretar_resultado(c) r)
 where c.aplicado and c.estado_sync is null;

-- ── 5. Operaciones idempotentes del móvil ──
-- Misma solicitud del mismo autor y del mismo tipo → resultado original («repetida»), sin otro cambio.
-- Una solicitud ajena o de otro tipo → error genérico (no revela nada de la operación de otra persona).
-- Orden de bloqueos: solicitud → (global 781342,1 → día) dentro de la función original. Nadie toma el
-- bloqueo de solicitud después del global, así que no hay interbloqueos.
create or replace function public.equipo_solicitud_previa(p_solicitud uuid, p_tipo text, p_cita_id integer,
                                                          out previa public.cambios, out valida boolean)
language plpgsql volatile security definer set search_path = public as $$
declare
  v_autor record;
begin
  select * into v_autor from public.equipo_autor();
  valida := p_solicitud is not null;
  if not valida then return; end if;
  perform pg_advisory_xact_lock(hashtext('equipo:solicitud:' || p_solicitud::text));
  select * into previa from public.cambios c where c.solicitud = p_solicitud;
  if previa.id is not null then
    valida := previa.tipo = p_tipo and previa.autor_id is not distinct from v_autor.autor_id
              and previa.autor_nombre = v_autor.autor_nombre
              and (p_cita_id is null or previa.cita_id is not distinct from p_cita_id);
  end if;
end $$;

create or replace function public.equipo_crear(
  p_trabajadora_id integer, p_fecha date, p_hora time, p_servicio_ids integer[],
  p_cliente_id integer, p_nombre text, p_apellido text, p_telefono text, p_notas text, p_solicitud uuid)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  p record;
  r jsonb;
begin
  select * into p from public.equipo_solicitud_previa(p_solicitud, 'crear', null);
  if not p.valida then return jsonb_build_object('ok', false, 'error', 'Solicitud no válida. Cierra la ventana y vuelve a intentarlo.'); end if;
  if (p.previa).id is not null then
    return jsonb_build_object('ok', true, 'repetida', true, 'solicitud', p_solicitud,
      'hora', to_char(((p.previa).horas)[1], 'HH24:MI'),
      'fin',  to_char(((p.previa).horas)[cardinality((p.previa).horas)] + interval '30 minutes', 'HH24:MI'));
  end if;
  perform set_config('equipo.solicitud', p_solicitud::text, true);
  r := public.equipo_crear(p_trabajadora_id, p_fecha, p_hora, p_servicio_ids, p_cliente_id, p_nombre, p_apellido,
                           p_telefono, coalesce(p_notas, ''));
  perform set_config('equipo.solicitud', '', true);
  if coalesce((r ->> 'ok')::boolean, false) then r := r || jsonb_build_object('solicitud', p_solicitud); end if;
  return r;
end $$;

create or replace function public.equipo_mover(p_cita_id integer, p_trabajadora_id integer, p_fecha date, p_hora time,
                                               p_solicitud uuid)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  p record;
  r jsonb;
begin
  select * into p from public.equipo_solicitud_previa(p_solicitud, 'mover', p_cita_id);
  if not p.valida then return jsonb_build_object('ok', false, 'error', 'Solicitud no válida. Cierra la ventana y vuelve a intentarlo.'); end if;
  if (p.previa).id is not null then
    return jsonb_build_object('ok', true, 'repetida', true, 'solicitud', p_solicitud);
  end if;
  perform set_config('equipo.solicitud', p_solicitud::text, true);
  r := public.equipo_mover(p_cita_id, p_trabajadora_id, p_fecha, p_hora);
  perform set_config('equipo.solicitud', '', true);
  if coalesce((r ->> 'ok')::boolean, false) then r := r || jsonb_build_object('solicitud', p_solicitud); end if;
  return r;
end $$;

create or replace function public.equipo_cancelar(p_cita_id integer, p_motivo text, p_solicitud uuid)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  p record;
  r jsonb;
begin
  select * into p from public.equipo_solicitud_previa(p_solicitud, 'cancelar', p_cita_id);
  if not p.valida then return jsonb_build_object('ok', false, 'error', 'Solicitud no válida. Cierra la ventana y vuelve a intentarlo.'); end if;
  if (p.previa).id is not null then
    return jsonb_build_object('ok', true, 'repetida', true, 'solicitud', p_solicitud);
  end if;
  perform set_config('equipo.solicitud', p_solicitud::text, true);
  r := public.equipo_cancelar(p_cita_id, coalesce(p_motivo, ''));
  perform set_config('equipo.solicitud', '', true);
  if coalesce((r ->> 'ok')::boolean, false) then r := r || jsonb_build_object('solicitud', p_solicitud); end if;
  return r;
end $$;

-- ── 6. Historial de operaciones ──
-- Trabajadora: solo los cambios que ha hecho ella (autor_id = su trabajadora).
-- Usuario del salón (salon_usuarios): todos los cambios del móvil y de los enlaces de las clientas,
-- con el nombre del autor; no los del propio escritorio (escritorio_reservar).
-- Sin teléfono ni apellido de la clienta: solo el nombre de pila para reconocer la cita.
create or replace function public.equipo_operaciones(p_dias integer default 14) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_autor record;
  v_salon boolean := public.es_salon();
  v_dias  integer := least(greatest(coalesce(p_dias, 14), 1), 31);
begin
  select * into v_autor from public.equipo_autor();
  return coalesce((select jsonb_agg(x.j order by x.creado desc) from (
    select c.creado, jsonb_build_object(
             'id', c.id, 'solicitud', c.solicitud, 'tipo', c.tipo, 'creado', c.creado,
             'fecha', c.fecha, 'hora', to_char(c.horas[1], 'HH24:MI'),
             'clienta', split_part(btrim(c.cliente_nombre), ' ', 1),
             'aplicado', c.aplicado, 'aplicado_en', c.aplicado_en,
             'estado', case when not c.aplicado then 'pendiente' else coalesce(c.estado_sync, 'indeterminada') end,
             'mensaje', case when c.aplicado then c.mensaje_sync else '' end,
             'revisar', c.aplicado and coalesce(c.estado_sync, 'indeterminada') in ('conflicto', 'indeterminada'),
             'autor', case when v_salon then c.autor_nombre end) as j
    from public.cambios c
    where c.creado >= now() - make_interval(days => v_dias)
      and case when v_salon then c.autor_nombre <> 'Escritorio'
               else c.autor_id is not null and c.autor_id = v_autor.autor_id end
    order by c.creado desc
    limit 50) x), '[]'::jsonb);
end $$;

-- ── 7. agenda_equipo: igual que antes + contrato y resultados ──
create or replace function public.agenda_equipo(p_desde date, p_hasta date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.equipo_autor();
  if p_desde is null or p_hasta is null or p_hasta < p_desde or p_hasta - p_desde > 62 then
    raise exception 'Fechas no válidas' using errcode = '22023';
  end if;

  return jsonb_build_object(
    'contrato', 2,
    'publicada', (select fecha from public.publicacion where id = 1),
    'personal', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'nombre', nombre, 'apellido', apellido, 'color', color,
                                                               'dias_libres', dias_libres, 'secciones', secciones) order by nombre)
                          from public.personal), '[]'),
    'horario', coalesce((select jsonb_agg(to_jsonb(h) order by h.dia) from public.horario h), '[]'),
    'dias_cerrados', coalesce((select jsonb_agg(c.fecha order by c.fecha) from public.dias_cerrados c
                               where c.fecha between p_desde and p_hasta), '[]'),
    'ausencias', coalesce((select jsonb_agg(to_jsonb(a)) from public.ausencias a
                           where a.desde <= p_hasta and a.hasta >= p_desde), '[]'),
    'citas', coalesce((select jsonb_agg(to_jsonb(v) order by v.fecha, v.horas[1]) from public.agenda_vigente(p_desde, p_hasta) v), '[]'),
    'resultados', public.equipo_operaciones(14));
end $$;

-- ── 8. Permisos (repetir este bloque si se vuelve a ejecutar permisos.sql de la app) ──
revoke all on function public.cambio_conservado(public.cambios), public.interpretar_resultado(public.cambios),
  public.cambios_estado_sync(), public.equipo_solicitud_previa(uuid, text, integer),
  public.equipo_crear(integer, date, time, integer[], integer, text, text, text, text, uuid),
  public.equipo_mover(integer, integer, date, time, uuid), public.equipo_cancelar(integer, text, uuid),
  public.equipo_operaciones(integer), public.agenda_equipo(date, date)
  from public, anon, authenticated;
grant execute on function
  public.equipo_crear(integer, date, time, integer[], integer, text, text, text, text, uuid),
  public.equipo_mover(integer, integer, date, time, uuid), public.equipo_cancelar(integer, text, uuid),
  public.equipo_operaciones(integer), public.agenda_equipo(date, date)
  to authenticated;

commit;

-- PostgREST recarga las funciones nuevas (en Supabase también se puede hacer desde el panel)
notify pgrst, 'reload schema';
