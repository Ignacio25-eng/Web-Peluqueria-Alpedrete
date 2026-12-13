-- SIMULACIÓN SINTÉTICA, solo para pruebas locales. NO es la definición real de producción (no se ha leído
-- producción). Imita lo que describen las migraciones ya aplicadas allí: agenda_equipo con «resultados
-- propios» (cada trabajadora solo los suyos, con aplicado/rechazado/conservada) y search_path reforzado,
-- con permiso solo para authenticated. Sirve para comprobar que el contrato 2 la conserva intacta y que la
-- reversión la restaura byte a byte con sus permisos.
create or replace function public.agenda_equipo(p_desde date, p_hasta date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_autor record;
begin
  select * into v_autor from public.equipo_autor();
  if p_desde is null or p_hasta is null or p_hasta < p_desde or p_hasta - p_desde > 62 then
    raise exception 'Fechas no válidas' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'simulacion_produccion', true,
    'publicada', (select fecha from public.publicacion where id = 1),
    'personal', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'nombre', nombre) order by nombre) from public.personal), '[]'),
    'citas', coalesce((select jsonb_agg(to_jsonb(v) order by v.fecha, v.horas[1]) from public.agenda_vigente(p_desde, p_hasta) v), '[]'),
    'resultados', coalesce((select jsonb_agg(jsonb_build_object('tipo', c.tipo, 'fecha', c.fecha, 'aplicado', c.aplicado,
                                    'rechazado', c.aplicado and c.resultado <> '', 'conservada', false, 'mensaje', c.resultado))
                            from public.cambios c where c.autor_id = v_autor.autor_id), '[]'));
end $$;
revoke all on function public.agenda_equipo(date, date) from public, anon, authenticated;
grant execute on function public.agenda_equipo(date, date) to authenticated;
