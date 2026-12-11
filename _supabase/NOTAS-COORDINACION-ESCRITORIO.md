# Notas para coordinar con el escritorio · Contrato v2

Para la sesión que adapta el escritorio. El formato de `aplicados[].resultado` acordado **no ha cambiado**. Lo que cambia en la revisión del 11 de diciembre es cómo se aplica la migración en el servidor.

## Cambios de la tercera revisión (servidor)
1. **La coordinación es obligatoria.** Si faltan `coordinacion-agendas.sql` (bloqueo `781342` en `equipo_crear/mover/cancelar` y `publicar_agenda`; `p_ignorar_cita is null` en `motivo_ocupado`) u otros objetos necesarios, la migración se detiene con un error (`55000`) que lista lo que falta. No queda nada a medias.
2. **`agenda_equipo` ya no se reescribe.** La versión vigente (en producción, la de `agenda_equipo_resultados_propios` con el `search_path` reforzado) se conserva intacta como `agenda_equipo_previa`. La nueva solo añade `contrato` y `resultados`. La definición original y sus permisos quedan en `equipo_contrato2_respaldo` para la reversión.
3. **`search_path = ''`** en todas las funciones nuevas, que usan nombres cualificados.
4. **Misma solicitud con otros datos** (otra hora, trabajadora, fecha, servicios, teléfono o nombre) devuelve `{ok:false, codigo:'solicitud_distinta'}`; nunca un éxito.
5. **Un solo sistema de estados:** `pendiente`, `sincronizada`, `conflicto`, `rechazada`, `indeterminada`. `conservada_conflicto` (PR #12) es un alias de `conflicto` en el móvil. Los campos `conservada` y `rechazado` se siguen enviando, pero se derivan del estado oficial.
6. **`cita_actual`** en el historial para mover y cancelar en `conflicto` o `rechazada`: dónde sigue la cita original. La propuesta sigue en `fecha` y `hora`.

## Compatibilidad con vuestros archivos (probado en PGlite con los archivos de `fix/agenda-concurrencia-escritorio`, commit 2bd83f1)
- **Orden:** `coordinacion-agendas.sql` → contrato 2 → `vinculo-trabajadoras.sql` → `permisos.sql`. Coincide con la cabecera de `vinculo-trabajadoras.sql`.
- **Delegación:** las sobrecargas con `p_solicitud` llaman a vuestras funciones coordinadas sin cambiarlas. Una prueba compara `pg_get_functiondef` de todas las funciones de `public` antes y después: solo cambia `agenda_equipo`.
- **`permisos.sql`** ya concede las firmas del contrato 2. `equipo_contrato2_respaldo` y `agenda_equipo_previa` quedan sin permisos.
- **`vinculo-trabajadoras.sql`:** el historial sigue al usuario de Auth. Cambiar el email no da acceso al historial de otra trabajadora, y un usuario sin vínculo no ve nada (probado).

## Dependencias pendientes del escritorio
- **D1.** Revisar que `coordinacion-agendas.sql` no deshace en producción `fix_pending_booking_occupancy` ni `serialize_booking_limits_and_confirmation_requests`. Redefine las mismas funciones, y nosotros no tenemos acceso a sus definiciones reales.
- **D2.** Si se vuelve a ejecutar `esquema.sql`, `mi_trabajadora()` vuelve al email. Hay que repetir `vinculo-trabajadoras.sql` (ya lo indicáis).
- **D3.** No enviar `\u0000` en `mensaje`: `jsonb` no lo admite y el resultado quedaría `indeterminada`.

## Aclaraciones (sin cambios)
- `v` admite `2` o `"2"`. Cualquier otro valor se trata como texto antiguo.
- `mensaje` se limita a 200 caracteres y los caracteres de control pasan a espacios. Se guarda como texto y el móvil lo escapa.
- La conservación de un alta se comprueba con `agenda.web_id = cambios.id` y depende de la ventana publicada.
- Reenviar un `id` con otro `resultado` recalcula el estado.
- Las reservas del propio escritorio no aparecen en el historial del móvil.

## Propuestas
| # | Propuesta | Estado |
|---|---|---|
| P1 | Vínculo por `auth.users.id` | Hecho en `vinculo-trabajadoras.sql`; probado con el contrato 2 |
| P2 | Teléfonos enmascarados y límite de búsquedas | **Aparcada** hasta que Begoña la autorice. Si se retoma, debe rehacerse sobre `agenda_equipo_previa` |
| P3 | Enviar siempre el formato 2, también para `sincronizada` | Pendiente de acordar |
| P4 | Cualquier migración que redefina `agenda_equipo` debe hacerlo sobre `agenda_equipo_previa` o antes del contrato 2 | Pendiente de acordar |
