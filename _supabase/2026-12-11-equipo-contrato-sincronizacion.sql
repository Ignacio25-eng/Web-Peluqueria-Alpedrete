-- ════════════════════════════════════════════════════════════════════
--  Equipo (móvil) · Contrato de sincronización 2 e idempotencia de operaciones
--
--  PREPARADA, NO APLICADA. No ejecutar en producción sin validarla antes en un proyecto de pruebas
--  (ver _supabase/DESPLIEGUE-Y-RECUPERACION.md). Se puede volver a ejecutar.
--
--  ORDEN OBLIGATORIO (supabase/DESPLIEGUE-INCREMENTAL.md del escritorio, commit ec957ff):
--    1. producción actual (sus migraciones ya aplicadas)
--    2. coordinacion-agendas.sql (escritorio, con identidades uid / cita_uid) ← REQUISITO: sin ella se detiene
--    3. ESTE ARCHIVO
--    4. vinculo-trabajadoras.sql (escritorio)
--    5. permisos.sql (escritorio; SIEMPRE el último). ⚠ Debe incluir también las dos firmas con p_cita_uid
--       (dependencia D4); si no, el móvil vuelve a las firmas sin esa protección (ver agenda_equipo.protege_cita).
--
--  Identidades (requisitos W1–W6 del escritorio):
--   · No escribe personal_usuarios, personal.uid, agenda.uid ni cambios.cita_uid (los rellena el escritorio y
--     su disparador cambios_identidad_cita).
--   · No usa el número de la trabajadora como identidad: el historial va por la identidad permanente de la ficha
--     (cambios.autor_uid, tomada del vínculo de la cuenta) o, si aún no la hay, por la cuenta de Auth
--     (cambios.autor_cuenta). Las operaciones anteriores a esta migración no tienen autoría segura: solo las ve el salón.
--   · Mover y cancelar pueden llevar p_cita_uid (la identidad de la cita que se vio): si la agenda del salón ha
--     cambiado y ese número es ya otra cita, no se toca nada («cita_cambiada»).
--
--  Todo va en UNA transacción. Si falta una dependencia se detiene con un error y no cambia nada.
--
--  Qué NO toca: equipo_crear/equipo_mover/equipo_cancelar originales, publicar_agenda, motivo_ocupado,
--  mi_trabajadora, las reservas públicas ni las políticas RLS. Las sobrecargas con p_solicitud delegan
--  en las funciones coordinadas, así que sus validaciones y bloqueos (global 781342,1 y día) se conservan.
--  agenda_equipo NO se reescribe: la versión vigente (con sus mejoras de producción: resultados propios,
--  search_path reforzado…) se guarda intacta como agenda_equipo_previa y la nueva solo le añade
--  «contrato» y «resultados». La definición original y sus permisos quedan en equipo_contrato2_respaldo
--  para que la reversión la restaure exactamente.
--
--  Qué añade:
--   1. Estados oficiales: pendiente, sincronizada, conflicto, rechazada, indeterminada.
--   2. Clave de idempotencia (solicitud) para crear, mover y cancelar. Misma solicitud y mismos datos →
--      resultado original; misma solicitud con OTROS datos → error (nunca un éxito engañoso).
--   3. Historial de operaciones (equipo_operaciones): cada trabajadora solo las suyas (por mi_trabajadora,
--      que tras vinculo-trabajadoras.sql es el identificador de Auth, no el email).
-- ════════════════════════════════════════════════════════════════════
begin;

-- ── 0. Dependencias obligatorias: si falta algo, error y nada cambia ──
do $$
declare
  falta text[] := '{}';
  f     text;
  col   text[];
begin
  foreach f in array array[
    'public.equipo_autor()', 'public.es_salon()', 'public.agenda_vigente(date, date)',
    'public.agenda_equipo(date, date)', 'public.publicar_agenda(jsonb)',
    'public.motivo_ocupado(integer, date, time[], integer)',
    'public.equipo_crear(integer, date, time, integer[], integer, text, text, text, text)',
    'public.equipo_mover(integer, integer, date, time)', 'public.equipo_cancelar(integer, text)'] loop
    if to_regprocedure(f) is null then falta := falta || ('función ' || f); end if;
  end loop;
  foreach col slice 1 in array array[
    ['cambios', 'id'], ['cambios', 'creado'], ['cambios', 'autor_id'], ['cambios', 'autor_nombre'], ['cambios', 'tipo'],
    ['cambios', 'cita_id'], ['cambios', 'trabajadora_id'], ['cambios', 'fecha'], ['cambios', 'horas'],
    ['cambios', 'servicio_ids'], ['cambios', 'cliente_nombre'], ['cambios', 'cliente_telefono'], ['cambios', 'aplicado'],
    ['cambios', 'aplicado_en'], ['cambios', 'resultado'], ['agenda', 'id'], ['agenda', 'web_id'], ['agenda', 'estado'],
    ['agenda', 'trabajadora_id'], ['agenda', 'fecha'], ['agenda', 'horas'],
    ['personal', 'uid'], ['agenda', 'uid'], ['cambios', 'cita_uid']] loop
    if not exists (select 1 from information_schema.columns
                   where table_schema = 'public' and table_name = col[1] and column_name = col[2]) then
      falta := falta || ('columna ' || col[1] || '.' || col[2]);
    end if;
  end loop;
  -- coordinacion-agendas.sql: bloqueo global en las escrituras y altas pendientes del móvil en motivo_ocupado
  if cardinality(falta) = 0 then
    foreach f in array array[
      'public.equipo_crear(integer, date, time, integer[], integer, text, text, text, text)',
      'public.equipo_mover(integer, integer, date, time)', 'public.equipo_cancelar(integer, text)',
      'public.publicar_agenda(jsonb)'] loop
      if position('781342' in pg_get_functiondef(f::regprocedure)) = 0 then
        falta := falta || (f || ' sin el bloqueo global de coordinacion-agendas.sql');
      end if;
    end loop;
    if position('p_ignorar_cita is null' in
                pg_get_functiondef('public.motivo_ocupado(integer, date, time[], integer)'::regprocedure)) = 0 then
      falta := falta || 'motivo_ocupado sin la corrección de altas pendientes de coordinacion-agendas.sql'::text;
    end if;
    if not exists (select 1 from pg_catalog.pg_trigger t where t.tgrelid = 'public.cambios'::regclass
                   and t.tgname = 'cambios_identidad_cita' and not t.tgisinternal) then
      falta := falta || 'disparador cambios_identidad_cita (identidad de las citas de coordinacion-agendas.sql)'::text;
    end if;
  end if;
  if cardinality(falta) > 0 then
    raise exception 'Contrato 2 de Equipo: faltan dependencias obligatorias. No se ha aplicado nada.'
      using errcode = '55000', detail = array_to_string(falta, '; '),
            hint = 'Aplica antes coordinacion-agendas.sql del escritorio (ver DESPLIEGUE-Y-RECUPERACION.md).';
  end if;
end $$;

-- ── 1. Columnas nuevas de cambios (no se borran nunca, ni al revertir) ──
alter table public.cambios add column if not exists solicitud    uuid;
alter table public.cambios add column if not exists estado_sync  text;
alter table public.cambios add column if not exists mensaje_sync text not null default '';
alter table public.cambios drop constraint if exists cambios_estado_sync_check;
alter table public.cambios add constraint cambios_estado_sync_check
  check (estado_sync is null or estado_sync in ('sincronizada', 'conflicto', 'rechazada', 'indeterminada'));
-- Autoría permanente (nunca el número de la ficha, que puede cambiar o reutilizarse)
alter table public.cambios add column if not exists autor_uid    uuid;   -- identidad permanente de la ficha
alter table public.cambios add column if not exists autor_cuenta uuid;   -- usuario de Auth que hizo la operación
create index if not exists cambios_autor_uid on public.cambios (autor_uid, creado desc) where autor_uid is not null;
create index if not exists cambios_autor_cuenta on public.cambios (autor_cuenta, creado desc) where autor_cuenta is not null;
create unique index if not exists cambios_solicitud on public.cambios (solicitud) where solicitud is not null;
create index if not exists cambios_autor_creado on public.cambios (autor_id, creado desc);
create index if not exists cambios_creado on public.cambios (creado desc);

-- ── 2. ¿Sigue el cambio reflejado en la agenda publicada por la app? ──
create or replace function public.cambio_conservado(c public.cambios) returns boolean
language sql stable security definer set search_path = '' as $$
  select case c.tipo
    when 'crear'     then exists (select 1 from public.agenda a where a.web_id = c.id::text)
    when 'mover'     then exists (select 1 from public.agenda a where a.id = c.cita_id and a.trabajadora_id = c.trabajadora_id
                                                                 and a.fecha = c.fecha and a.horas = c.horas)
    when 'cancelar'  then exists (select 1 from public.agenda a where a.id = c.cita_id and a.estado = 'cancelada')
    when 'confirmar' then exists (select 1 from public.agenda a where a.id = c.cita_id and a.estado = 'confirmada')
    else false
  end;
$$;

-- ── 2b. Identidad permanente de la trabajadora que ha entrado (nunca el número, el nombre ni el email) ──
-- Con vinculo-trabajadoras.sql: el uid de la ficha vinculada a la cuenta (vínculo activo). Antes de ese archivo,
-- o con una versión que no tenga identidades: el uid de la ficha que da mi_trabajadora() en este momento.
create or replace function public.equipo_mi_identidad() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  v uuid;
begin
  if auth.uid() is null then return null; end if;
  if to_regclass('public.personal_usuarios') is not null then
    begin
      execute 'select v.trabajadora_uid from public.personal_usuarios v
                where v.user_id = $1 and v.estado = ''activo'' and v.trabajadora_uid is not null limit 1'
        into v using auth.uid();
      return v;   -- vínculo provisional o en revisión: sin identidad (no se adivina)
    exception when undefined_column then
      null;       -- vínculo antiguo sin identidades: como antes de vinculo-trabajadoras.sql
    end;
  end if;
  select p.uid into v from public.personal p where p.id = public.mi_trabajadora();
  return v;
end $$;

-- ── 3. Interpretación de aplicados[].resultado (formato acordado con el escritorio) ──
--   ''                                                        → sincronizada
--   '{"v":2,"estado":"sincronizada|conflicto|rechazada","mensaje":"…"}' → ese estado
--   cualquier otro texto (escritorios antiguos)               → conflicto si sigue en la agenda; si no, indeterminada
--   «rechazada» con el cambio conservado en la agenda          → conflicto (nunca «rechazada» si se conservó)
create or replace function public.interpretar_resultado(c public.cambios, out estado text, out mensaje text)
language plpgsql stable security definer set search_path = '' as $$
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

-- ── 4. Disparador: estado al marcar un cambio como aplicado; guarda la solicitud ──
create or replace function public.cambios_estado_sync() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_solicitud text;
begin
  if tg_op = 'INSERT' then
    v_solicitud := nullif(current_setting('equipo.solicitud', true), '');
    if new.solicitud is null and v_solicitud is not null then new.solicitud := v_solicitud::uuid; end if;
    -- Autoría permanente: la cuenta que hace la operación y, si es una trabajadora, la identidad de su ficha.
    -- cita_uid NO se toca: la rellena cambios_identidad_cita (escritorio).
    if auth.uid() is not null then
      new.autor_cuenta := coalesce(new.autor_cuenta, auth.uid());
      if new.autor_id is not null and new.autor_uid is null then new.autor_uid := public.equipo_mi_identidad(); end if;
    end if;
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

update public.cambios c
   set (estado_sync, mensaje_sync) = (select r.estado, r.mensaje from public.interpretar_resultado(c) r)
 where c.aplicado and c.estado_sync is null;

-- ── 5. Operaciones idempotentes del móvil ──
-- Misma solicitud, mismo autor, mismo tipo y mismos datos → resultado original («repetida»).
-- Solicitud ajena, de otro tipo o con otros datos → error genérico (no revela nada ni finge un éxito).
-- Orden de bloqueos: solicitud → (global 781342,1 → día) dentro de la función coordinada. Sin interbloqueos.
create or replace function public.equipo_solicitud_previa(p_solicitud uuid, p_tipo text, p_cita_id integer,
                                                          out previa public.cambios, out valida boolean)
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_autor record;
begin
  select * into v_autor from public.equipo_autor();
  valida := p_solicitud is not null;
  if not valida then return; end if;
  perform pg_advisory_xact_lock(hashtext('equipo:solicitud:' || p_solicitud::text));
  select * into previa from public.cambios c where c.solicitud = p_solicitud;
  if previa.id is not null then
    -- La autora se reconoce por su cuenta, no por el número de ficha (que puede cambiar entre el envío y el reintento)
    valida := previa.tipo = p_tipo
              and case when previa.autor_cuenta is not null then previa.autor_cuenta = auth.uid()
                       else previa.autor_id is not distinct from v_autor.autor_id and previa.autor_nombre = v_autor.autor_nombre end
              and (p_cita_id is null or previa.cita_id is not distinct from p_cita_id);
  end if;
end $$;

create or replace function public.equipo_crear(
  p_trabajadora_id integer, p_fecha date, p_hora time, p_servicio_ids integer[],
  p_cliente_id integer, p_nombre text, p_apellido text, p_telefono text, p_notas text, p_solicitud uuid)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  p record;
  r jsonb;
begin
  select * into p from public.equipo_solicitud_previa(p_solicitud, 'crear', null);
  if not p.valida then return jsonb_build_object('ok', false, 'codigo', 'solicitud_no_valida', 'error', 'Solicitud no válida. Cierra la ventana y vuelve a intentarlo.'); end if;
  if (p.previa).id is not null then
    if (p.previa).trabajadora_id is distinct from p_trabajadora_id or (p.previa).fecha is distinct from p_fecha
       or ((p.previa).horas)[1] is distinct from p_hora or (p.previa).servicio_ids is distinct from p_servicio_ids
       or regexp_replace((p.previa).cliente_telefono, '\D', '', 'g') <> regexp_replace(coalesce(p_telefono, ''), '\D', '', 'g')
       or (p.previa).cliente_nombre <> left(btrim(coalesce(p_nombre, '')), 60) then
      return jsonb_build_object('ok', false, 'codigo', 'solicitud_distinta', 'error', 'Esta solicitud ya se envió con otros datos. Cierra la ventana y vuelve a intentarlo.');
    end if;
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
language plpgsql volatile security definer set search_path = '' as $$
declare
  p record;
  r jsonb;
begin
  select * into p from public.equipo_solicitud_previa(p_solicitud, 'mover', p_cita_id);
  if not p.valida then return jsonb_build_object('ok', false, 'codigo', 'solicitud_no_valida', 'error', 'Solicitud no válida. Cierra la ventana y vuelve a intentarlo.'); end if;
  if (p.previa).id is not null then
    if (p.previa).trabajadora_id is distinct from p_trabajadora_id or (p.previa).fecha is distinct from p_fecha
       or ((p.previa).horas)[1] is distinct from p_hora then
      return jsonb_build_object('ok', false, 'codigo', 'solicitud_distinta', 'error', 'Esta solicitud ya se envió con otros datos. Cierra la ventana y vuelve a intentarlo.');
    end if;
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
language plpgsql volatile security definer set search_path = '' as $$
declare
  p record;
  r jsonb;
begin
  select * into p from public.equipo_solicitud_previa(p_solicitud, 'cancelar', p_cita_id);
  if not p.valida then return jsonb_build_object('ok', false, 'codigo', 'solicitud_no_valida', 'error', 'Solicitud no válida. Cierra la ventana y vuelve a intentarlo.'); end if;
  if (p.previa).id is not null then
    return jsonb_build_object('ok', true, 'repetida', true, 'solicitud', p_solicitud);
  end if;
  perform set_config('equipo.solicitud', p_solicitud::text, true);
  r := public.equipo_cancelar(p_cita_id, coalesce(p_motivo, ''));
  perform set_config('equipo.solicitud', '', true);
  if coalesce((r ->> 'ok')::boolean, false) then r := r || jsonb_build_object('solicitud', p_solicitud); end if;
  return r;
end $$;

-- ── 5b. Mover y cancelar con la identidad de la cita que vio el móvil (p_cita_uid) ──
-- Escenario: el móvil tiene una agenda vieja; el salón restaura una copia y renumera; el número 500 que ve el
-- móvil ahora es OTRA cita. Con p_cita_uid, la operación solo sigue si agenda.id = p_cita_id sigue siendo la cita
-- con esa identidad. Se comprueba con el bloqueo global (781342,1) tomado, el mismo que publicar_agenda: la agenda
-- no puede cambiar entre la comprobación y el alta del cambio, así que cambios_identidad_cita (escritorio) guarda la
-- misma identidad. Orden de bloqueos: solicitud → global → día (igual que el resto).
-- p_cita_uid null solo vale si esa cita tampoco tiene identidad (escritorio anterior); si la tiene, la agenda del
-- móvil es anterior a las identidades y se pide actualizarla.
create or replace function public.equipo_cita_vista(p_cita_id integer, p_cita_uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.agenda a where a.id = p_cita_id and a.uid is not distinct from p_cita_uid);
$$;

create or replace function public.equipo_mover(p_cita_id integer, p_trabajadora_id integer, p_fecha date, p_hora time,
                                               p_solicitud uuid, p_cita_uid uuid)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  p record;
begin
  select * into p from public.equipo_solicitud_previa(p_solicitud, 'mover', p_cita_id);
  if p.valida and (p.previa).id is not null then
    if (p.previa).cita_uid is distinct from p_cita_uid then
      return jsonb_build_object('ok', false, 'codigo', 'solicitud_distinta', 'error', 'Esta solicitud ya se envió con otros datos. Cierra la ventana y vuelve a intentarlo.');
    end if;
    return public.equipo_mover(p_cita_id, p_trabajadora_id, p_fecha, p_hora, p_solicitud);   -- «repetida»
  end if;
  if p.valida then
    perform pg_advisory_xact_lock(781342, 1);
    if not public.equipo_cita_vista(p_cita_id, p_cita_uid) then
      return jsonb_build_object('ok', false, 'codigo', 'cita_cambiada',
        'error', 'La agenda del salón ha cambiado y esta cita ya no es la que tenías en pantalla. Actualiza la agenda y vuelve a intentarlo.');
    end if;
  end if;
  return public.equipo_mover(p_cita_id, p_trabajadora_id, p_fecha, p_hora, p_solicitud);
end $$;

create or replace function public.equipo_cancelar(p_cita_id integer, p_motivo text, p_solicitud uuid, p_cita_uid uuid)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  p record;
begin
  select * into p from public.equipo_solicitud_previa(p_solicitud, 'cancelar', p_cita_id);
  if p.valida and (p.previa).id is not null then
    if (p.previa).cita_uid is distinct from p_cita_uid then
      return jsonb_build_object('ok', false, 'codigo', 'solicitud_distinta', 'error', 'Esta solicitud ya se envió con otros datos. Cierra la ventana y vuelve a intentarlo.');
    end if;
    return public.equipo_cancelar(p_cita_id, p_motivo, p_solicitud);
  end if;
  if p.valida then
    perform pg_advisory_xact_lock(781342, 1);
    if not public.equipo_cita_vista(p_cita_id, p_cita_uid) then
      return jsonb_build_object('ok', false, 'codigo', 'cita_cambiada',
        'error', 'La agenda del salón ha cambiado y esta cita ya no es la que tenías en pantalla. Actualiza la agenda y vuelve a intentarlo.');
    end if;
  end if;
  return public.equipo_cancelar(p_cita_id, p_motivo, p_solicitud);
end $$;

-- ── 6. Historial de operaciones ──
-- Trabajadora: solo sus cambios (autor_id = mi_trabajadora(), vinculada por identificador de Auth).
-- Salón: todos los del móvil y de las clientas, con autor; no los del propio escritorio.
-- Sin teléfono ni apellido. «conservada» y «rechazado» se derivan del estado oficial para los móviles que
-- aún leen esos campos (PR #12); no son otro sistema de estados. En mover/cancelar en conflicto o
-- rechazados, «cita_actual» dice dónde sigue la cita original (la propuesta es fecha/hora).
create or replace function public.equipo_operaciones(p_dias integer default 14) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_autor  record;
  v_salon  boolean := public.es_salon();
  v_dias   integer := least(greatest(coalesce(p_dias, 14), 1), 31);
  v_uid    uuid;
  v_cuenta uuid := auth.uid();
begin
  select * into v_autor from public.equipo_autor();   -- sin acceso → 42501
  v_uid := public.equipo_mi_identidad();
  return coalesce((select jsonb_agg(x.j order by x.creado desc) from (
    select c.creado, jsonb_build_object(
             'id', c.id, 'solicitud', c.solicitud, 'tipo', c.tipo, 'creado', c.creado,
             'fecha', c.fecha, 'hora', to_char(c.horas[1], 'HH24:MI'),
             'clienta', split_part(btrim(c.cliente_nombre), ' ', 1),
             'aplicado', c.aplicado, 'aplicado_en', c.aplicado_en,
             'estado', e.estado,
             'conservada', e.estado = 'conflicto',
             'rechazado', e.estado = 'rechazada',
             'mensaje', case when c.aplicado then c.mensaje_sync else '' end,
             'revisar', e.estado in ('conflicto', 'indeterminada'),
             'cita_actual', case when c.tipo in ('mover', 'cancelar') and e.estado in ('conflicto', 'rechazada') then
               (select jsonb_build_object('fecha', a.fecha, 'hora', to_char(a.horas[1], 'HH24:MI'), 'estado', a.estado)
                  from public.agenda a where a.id = c.cita_id limit 1) end,
             'autor', case when v_salon then c.autor_nombre end) as j
    from public.cambios c
    cross join lateral (select case when not c.aplicado then 'pendiente'
                                    else coalesce(c.estado_sync, 'indeterminada') end as estado) e
    where c.creado >= now() - make_interval(days => v_dias)
      -- Trabajadora: SOLO por identidad permanente de la ficha o, para lo hecho antes de tener identidad, por su
      -- cuenta de Auth. Nunca por número, nombre ni email: un número reutilizado no hereda el historial de nadie.
      -- Lo anterior a esta migración (sin autor_uid ni autor_cuenta) no tiene autoría segura: solo lo ve el salón.
      and case when v_salon then c.autor_nombre <> 'Escritorio'
               else c.autor_id is not null
                    and ((c.autor_uid is not null and c.autor_uid = v_uid)
                         or (c.autor_uid is null and c.autor_cuenta is not null and c.autor_cuenta = v_cuenta)) end
    order by c.creado desc
    limit 50) x), '[]'::jsonb);
end $$;

-- ── 7. agenda_equipo: la versión vigente intacta + contrato y resultados ──
create table if not exists public.equipo_contrato2_respaldo (
  objeto     text        primary key,
  definicion text        not null,
  permisos   text,
  guardado   timestamptz not null default now()
);
alter table public.equipo_contrato2_respaldo enable row level security;   -- sin políticas: nadie desde la API
revoke all on public.equipo_contrato2_respaldo from public, anon, authenticated;

do $$
declare
  def text := pg_get_functiondef('public.agenda_equipo(date, date)'::regprocedure);
begin
  if position('equipo-contrato-2' in def) = 0 then
    -- Primera aplicación (o tras revertir): guardar la versión vigente y conservarla como agenda_equipo_previa
    insert into public.equipo_contrato2_respaldo (objeto, definicion, permisos)
    values ('agenda_equipo', def,
            (select p.proacl::text from pg_catalog.pg_proc p where p.oid = 'public.agenda_equipo(date, date)'::regprocedure))
    on conflict (objeto) do update set definicion = excluded.definicion, permisos = excluded.permisos, guardado = now();
    execute regexp_replace(def, 'FUNCTION public\.agenda_equipo\(', 'FUNCTION public.agenda_equipo_previa(');
  elsif to_regprocedure('public.agenda_equipo_previa(date, date)') is null then
    raise exception 'agenda_equipo ya es la del contrato 2 pero falta agenda_equipo_previa: usa el script de reversión antes de repetir.'
      using errcode = '55000';
  end if;
end $$;

create or replace function public.agenda_equipo(p_desde date, p_hasta date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  -- equipo-contrato-2: la versión anterior (agenda_equipo_previa) valida quién llama y las fechas
  -- Además: cita_uid de cada cita de la agenda (W6; es un identificador opaco de una cita que ya ve) y
  -- protege_cita, que dice si el móvil puede usar las firmas con p_cita_uid (si permisos.sql las ha quitado, no).
  return (
    with base as (select public.agenda_equipo_previa(p_desde, p_hasta) as d)
    select b.d
      || jsonb_build_object('citas', coalesce((
           select jsonb_agg(case when jsonb_typeof(c -> 'cita_id') = 'number'
                                 then c || jsonb_build_object('cita_uid',
                                        (select a.uid from public.agenda a where a.id = (c ->> 'cita_id')::integer))
                                 else c end order by o)
           from jsonb_array_elements(coalesce(b.d -> 'citas', '[]'::jsonb)) with ordinality x(c, o)), '[]'::jsonb))
      || jsonb_build_object('contrato', 2, 'resultados', public.equipo_operaciones(14),
           'protege_cita', pg_catalog.has_function_privilege('authenticated',
              'public.equipo_mover(integer, integer, date, time, uuid, uuid)', 'execute')
            and pg_catalog.has_function_privilege('authenticated',
              'public.equipo_cancelar(integer, text, uuid, uuid)', 'execute'))
    from base b);
end $$;

-- ── 8. Permisos (permisos.sql del escritorio ya incluye estas firmas) ──
revoke all on function public.cambio_conservado(public.cambios), public.interpretar_resultado(public.cambios),
  public.cambios_estado_sync(), public.equipo_solicitud_previa(uuid, text, integer),
  public.equipo_crear(integer, date, time, integer[], integer, text, text, text, text, uuid),
  public.equipo_mover(integer, integer, date, time, uuid), public.equipo_cancelar(integer, text, uuid),
  public.equipo_operaciones(integer), public.agenda_equipo(date, date), public.agenda_equipo_previa(date, date),
  public.equipo_mi_identidad(), public.equipo_cita_vista(integer, uuid),
  public.equipo_mover(integer, integer, date, time, uuid, uuid), public.equipo_cancelar(integer, text, uuid, uuid)
  from public, anon, authenticated;
grant execute on function
  public.equipo_crear(integer, date, time, integer[], integer, text, text, text, text, uuid),
  public.equipo_mover(integer, integer, date, time, uuid), public.equipo_cancelar(integer, text, uuid),
  public.equipo_mover(integer, integer, date, time, uuid, uuid), public.equipo_cancelar(integer, text, uuid, uuid),
  public.equipo_operaciones(integer), public.agenda_equipo(date, date)
  to authenticated;

-- PostgREST recarga las funciones al confirmar (NOTIFY es transaccional)
notify pgrst, 'reload schema';

commit;
