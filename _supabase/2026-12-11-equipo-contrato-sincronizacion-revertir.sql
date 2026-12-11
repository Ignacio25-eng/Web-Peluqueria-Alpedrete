-- ════════════════════════════════════════════════════════════════════
--  REVERSIÓN de 2026-12-11-equipo-contrato-sincronizacion.sql (contrato 2)
--
--  Solo para recuperarse de un fallo tras aplicarla (ver _supabase/DESPLIEGUE-Y-RECUPERACION.md).
--  PREPARADA, NO APLICADA. Se puede ejecutar varias veces.
--
--  Qué hace: quita el disparador, las sobrecargas con p_solicitud, el historial y las funciones
--  internas, y deja agenda_equipo como en esquema.sql (sin «contrato» ni «resultados»).
--  Qué conserva: las columnas solicitud, estado_sync y mensaje_sync de cambios y sus índices. No
--  molestan a las funciones antiguas (todas nombran sus columnas) y así no se pierde información.
--
--  Efecto en las apps: el móvil nuevo deja de ver «contrato: 2» y vuelve solo a las firmas antiguas
--  (sin idempotencia). El escritorio puede seguir enviando el formato 2: queda como texto en
--  «resultado», igual que con un servidor sin migrar.
-- ════════════════════════════════════════════════════════════════════
begin;

drop trigger if exists cambios_estado_sync on public.cambios;
drop function if exists public.cambios_estado_sync();
drop function if exists public.equipo_crear(integer, date, time, integer[], integer, text, text, text, text, uuid);
drop function if exists public.equipo_mover(integer, integer, date, time, uuid);
drop function if exists public.equipo_cancelar(integer, text, uuid);
drop function if exists public.equipo_solicitud_previa(uuid, text, integer);
drop function if exists public.equipo_operaciones(integer);
drop function if exists public.interpretar_resultado(public.cambios);
drop function if exists public.cambio_conservado(public.cambios);

-- agenda_equipo exactamente como en esquema.sql
create or replace function public.agenda_equipo(p_desde date, p_hasta date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.equipo_autor();
  if p_desde is null or p_hasta is null or p_hasta < p_desde or p_hasta - p_desde > 62 then
    raise exception 'Fechas no válidas' using errcode = '22023';
  end if;

  return jsonb_build_object(
    'publicada', (select fecha from public.publicacion where id = 1),
    'personal', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'nombre', nombre, 'apellido', apellido, 'color', color,
                                                               'dias_libres', dias_libres, 'secciones', secciones) order by nombre)
                          from public.personal), '[]'),
    'horario', coalesce((select jsonb_agg(to_jsonb(h) order by h.dia) from public.horario h), '[]'),
    'dias_cerrados', coalesce((select jsonb_agg(c.fecha order by c.fecha) from public.dias_cerrados c
                               where c.fecha between p_desde and p_hasta), '[]'),
    'ausencias', coalesce((select jsonb_agg(to_jsonb(a)) from public.ausencias a
                           where a.desde <= p_hasta and a.hasta >= p_desde), '[]'),
    'citas', coalesce((select jsonb_agg(to_jsonb(v) order by v.fecha, v.horas[1]) from public.agenda_vigente(p_desde, p_hasta) v), '[]'));
end $$;
revoke all on function public.agenda_equipo(date, date) from public, anon;
grant execute on function public.agenda_equipo(date, date) to authenticated;

commit;
notify pgrst, 'reload schema';
