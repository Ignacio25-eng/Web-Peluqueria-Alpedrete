-- ════════════════════════════════════════════════════════════════════
--  REVERSIÓN del contrato de sincronización 2 de Equipo
--
--  PREPARADA, NO APLICADA. Solo si el contrato 2 da problemas en producción. Se puede repetir.
--  Una transacción: si algo no cuadra se detiene con un error y no cambia nada.
--
--  Qué hace:
--   · Restaura agenda_equipo EXACTAMENTE como estaba antes de aplicar el contrato 2 (la definición y los
--     permisos guardados en equipo_contrato2_respaldo): conserva resultados propios, search_path reforzado
--     y cualquier otra mejora de producción. Comprueba que la definición restaurada es idéntica.
--   · Quita el disparador, las sobrecargas con p_solicitud, el historial y las funciones internas.
--
--  Qué NO hace (a propósito):
--   · No borra datos: citas, reservas, cambios pendientes, resultados, ni las columnas solicitud,
--     estado_sync, mensaje_sync, autor_uid y autor_cuenta (solo dejan de actualizarse). Tampoco borra el respaldo.
--   · No toca personal_usuarios, personal.uid, agenda.uid ni cambios.cita_uid (son del escritorio).
--   · No toca las funciones del escritorio (coordinación, vínculo, permisos) ni las de las reservas públicas.
--
--  Compatibilidad tras revertir: móvil de main y de la PR #12 (sin p_solicitud) y escritorio con o sin
--  contrato 2 funcionan. El móvil de esta PR (#11) sigue funcionando: ve el contrato ausente y vuelve a la
--  firma antigua (sin idempotencia). Ver DESPLIEGUE-Y-RECUPERACION.md.
-- ════════════════════════════════════════════════════════════════════
begin;

do $$
declare
  actual text := pg_get_functiondef('public.agenda_equipo(date, date)'::regprocedure);
  r      record;
  g      record;
begin
  if position('equipo-contrato-2' in actual) > 0 then
    if to_regclass('public.equipo_contrato2_respaldo') is null then
      raise exception 'No hay respaldo de agenda_equipo: no se revierte para no perder la versión de producción.' using errcode = '55000';
    end if;
    select * into r from public.equipo_contrato2_respaldo where objeto = 'agenda_equipo';
    if r.definicion is null or position('equipo-contrato-2' in r.definicion) > 0 then
      raise exception 'El respaldo de agenda_equipo falta o no es válido: no se revierte.' using errcode = '55000';
    end if;
    execute r.definicion;
    -- Permisos exactos de antes: fuera todos y se devuelven los guardados
    revoke all on function public.agenda_equipo(date, date) from public, anon, authenticated;
    for g in select case when a.grantee = 0 then 'public' else a.grantee::regrole::text end as rol
               from pg_catalog.aclexplode(coalesce(r.permisos, '{}')::aclitem[]) a
              where a.privilege_type = 'EXECUTE'
                and (a.grantee = 0 or a.grantee::regrole::text in ('anon', 'authenticated')) loop
      execute format('grant execute on function public.agenda_equipo(date, date) to %s', g.rol);
    end loop;
    if pg_get_functiondef('public.agenda_equipo(date, date)'::regprocedure) is distinct from r.definicion then
      raise exception 'agenda_equipo restaurada no coincide con el respaldo: no se revierte.' using errcode = '55000';
    end if;
  end if;
end $$;

drop trigger if exists cambios_estado_sync on public.cambios;
drop function if exists public.cambios_estado_sync();
drop function if exists public.equipo_mover(integer, integer, date, time, uuid, uuid);
drop function if exists public.equipo_cancelar(integer, text, uuid, uuid);
drop function if exists public.equipo_cita_vista(integer, uuid);
drop function if exists public.equipo_crear(integer, date, time, integer[], integer, text, text, text, text, uuid);
drop function if exists public.equipo_mover(integer, integer, date, time, uuid);
drop function if exists public.equipo_cancelar(integer, text, uuid);
drop function if exists public.equipo_operaciones(integer);
drop function if exists public.equipo_solicitud_previa(uuid, text, integer);
drop function if exists public.interpretar_resultado(public.cambios);
drop function if exists public.cambio_conservado(public.cambios);
drop function if exists public.agenda_equipo_previa(date, date);
drop function if exists public.equipo_mi_identidad();

notify pgrst, 'reload schema';

commit;

-- Comprobación tras revertir (solo lectura):
--   select pg_get_functiondef('public.agenda_equipo(date, date)'::regprocedure)
--          = (select definicion from public.equipo_contrato2_respaldo where objeto = 'agenda_equipo') as restaurada;
--   select count(*) filter (where not aplicado) as pendientes, count(*) as total from public.cambios;
