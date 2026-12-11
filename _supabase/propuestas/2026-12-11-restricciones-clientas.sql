-- ════════════════════════════════════════════════════════════════════
--  PROPUESTA (pendiente de decisión de la propietaria) · Acceso a teléfonos y fichas de clientas
--
--  APARCADA: no aplicar. Su agenda_equipo es anterior a la revisión que envuelve la versión de producción
--  (agenda_equipo_previa); antes de usarla habría que rehacerla sobre esa versión para no perder
--  «resultados propios» ni el search_path reforzado.
--
--  NO forma parte del contrato de sincronización 2 ni de su despliegue. Requiere aplicar antes
--  2026-12-11-equipo-contrato-sincronizacion.sql (redefine agenda_equipo sobre esa versión).
--  Probada en PostgreSQL local: _supabase/pruebas/propuesta-clientas.test.mjs.
--
--  Objetivo: reducir lo que una cuenta de trabajadora puede extraer sin estorbar el trabajo diario.
--   1. Agenda: teléfono completo en tus citas y en las de HOY y MAÑANA de todo el equipo (para avisar
--      de retrasos o cubrir a una compañera). En el resto de citas de otras trabajadoras, enmascarado
--      («••• ••• 123»). El usuario del salón lo ve todo. El móvil ya muestra el enmascarado sin enlace.
--   2. Búsqueda de clientas: mínimo 3 letras o 4 cifras (antes 2/3), como mucho 30 búsquedas cada 10
--      minutos por usuario (después, error 429: el móvil dice «Demasiados intentos seguidos») y registro
--      de cada búsqueda (quién, cuándo y cuántos resultados; NUNCA el texto buscado) para el salón.
--   Lo que NO cambia: dar, mover y cancelar citas; elegir una clienta registrada al dar una cita (la
--   búsqueda sigue devolviendo su teléfono, que la cita necesita); la app de escritorio.
-- ════════════════════════════════════════════════════════════════════
begin;

create table if not exists public.consultas_clientas (
  id         bigserial   primary key,
  user_id    uuid        not null,
  momento    timestamptz not null default now(),
  resultados integer     not null default 0
);
create index if not exists consultas_clientas_usuario on public.consultas_clientas (user_id, momento desc);
alter table public.consultas_clientas enable row level security;
drop policy if exists salon_lee on public.consultas_clientas;
create policy salon_lee on public.consultas_clientas for select to authenticated using (public.es_salon());
revoke all on public.consultas_clientas from anon, authenticated;
grant select on public.consultas_clientas to authenticated;

create or replace function public.buscar_clientas(p_q text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  v_q     text := lower(btrim(coalesce(p_q, '')));
  v_dig   text := regexp_replace(coalesce(p_q, ''), '\D', '', 'g');
  v_salon boolean := public.es_salon();
  v_r     jsonb;
begin
  perform public.equipo_autor();
  if length(v_q) > 120 or (length(v_q) < 3 and length(v_dig) < 4) then return '[]'::jsonb; end if;
  if not v_salon then
    perform pg_advisory_xact_lock(hashtext('consultas:' || auth.uid()::text));
    if (select count(*) from public.consultas_clientas where user_id = auth.uid() and momento > now() - interval '10 minutes') >= 30 then
      raise exception 'Demasiadas búsquedas de clientas seguidas' using errcode = 'PT429';
    end if;
  end if;
  v_r := coalesce((select jsonb_agg(to_jsonb(x)) from (
    select c.id, c.nombre, c.apellido, c.telefono
    from public.clientes_equipo c
    where (length(v_q) >= 3 and strpos(lower(c.nombre || ' ' || c.apellido), v_q) > 0)
       or (length(v_dig) >= 4 and regexp_replace(c.telefono, '\D', '', 'g') like '%' || v_dig || '%')
    order by c.nombre, c.apellido
    limit 8) x), '[]'::jsonb);
  insert into public.consultas_clientas (user_id, resultados) values (auth.uid(), jsonb_array_length(v_r));
  delete from public.consultas_clientas where momento < now() - interval '90 days';
  return v_r;
end $$;

-- Teléfono para quien consulta: completo, o enmascarado si es una cita de otra trabajadora fuera de hoy/mañana
create or replace function public.telefono_visible(p_telefono text, p_trabajadora integer, p_fecha date) returns text
language plpgsql stable security definer set search_path = public as $$
declare
  v_hoy date := (now() at time zone 'Europe/Madrid')::date;
  v_dig text := regexp_replace(coalesce(p_telefono, ''), '\D', '', 'g');
begin
  if public.es_salon() or p_trabajadora is not distinct from public.mi_trabajadora() or p_fecha between v_hoy and v_hoy + 1
     or v_dig = '' then
    return coalesce(p_telefono, '');
  end if;
  return '••• ••• ' || right(v_dig, 3);
end $$;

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
    'citas', coalesce((select jsonb_agg(to_jsonb(v) || jsonb_build_object('cliente_telefono',
                                          public.telefono_visible(v.cliente_telefono, v.trabajadora_id, v.fecha))
                                        order by v.fecha, v.horas[1])
                       from public.agenda_vigente(p_desde, p_hasta) v), '[]'),
    'resultados', public.equipo_operaciones(14));
end $$;

revoke all on function public.buscar_clientas(text), public.telefono_visible(text, integer, date), public.agenda_equipo(date, date)
  from public, anon, authenticated;
grant execute on function public.buscar_clientas(text), public.agenda_equipo(date, date) to authenticated;

commit;
notify pgrst, 'reload schema';
