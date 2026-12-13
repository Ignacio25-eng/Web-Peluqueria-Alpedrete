# Notas para coordinar con el escritorio · Contrato v2

Para la sesión que adapta el escritorio. El formato de `aplicados[].resultado` acordado **no ha cambiado**. Lo que cambia en la revisión del 11 de diciembre es cómo se aplica la migración en el servidor.

## Integración con la identidad permanente (escritorio `ec957ff`, rama `trabajo/agenda-idempotencia`)

Probado con los archivos exactos de `ec957ff34bced6e5b96af02a26766283a7cbbb4c` (solo lectura): `coordinacion-agendas.sql`, `vinculo-trabajadoras.sql`, `permisos.sql` y `pruebas/supabase-local/simular-produccion.sql`, sobre el `esquema.sql` de `main` (84b71a7).

| Req. | Cómo lo cumple la web |
|---|---|
| W1 | No escribe `personal_usuarios`, `personal.uid`, `agenda.uid` ni `cambios.cita_uid`; lo comprueba una prueba sobre el texto de la migración. `cita_uid` lo rellena `cambios_identidad_cita`. La migración se detiene si faltan esas columnas o ese disparador, por ejemplo con la coordinación anterior `2bd83f1` (probado). |
| W2 | Las pruebas publican `uid` estable por ficha y por cita, y vinculan con `equipo_vincular(id, email)`. |
| W3 | Ese resultado es `conflicto`, con `conservada: true`, `rechazado: false` y «Necesita revisión». Probado en el servidor (mover y cancelar) y en el móvil (mover, cancelar y confirmar). |
| W4 | El historial ya no compara números. Nuevas columnas propias: `cambios.autor_uid` (identidad de la ficha, tomada del vínculo de la cuenta) y `cambios.autor_cuenta` (usuario de Auth). El móvil guarda los avisos vistos por cuenta, no por número. |
| W5 | Orden: coordinación → contrato 2 → vínculo → permisos. La prueba sin coordinación parte de `esquema.sql` de `main`. |
| W6 | `agenda_equipo` expone `cita_uid`, un identificador opaco de una cita que la trabajadora ya ve. Lo usa la protección de abajo. |

**Agenda desactualizada tras restaurar y renumerar.** El disparador por sí solo no basta: con el número viejo, capturaría la identidad de la cita que ahora tiene ese número. Por eso hay firmas nuevas:
- `equipo_mover(p_cita_id, p_trabajadora_id, p_fecha, p_hora, p_solicitud, p_cita_uid)` y `equipo_cancelar(p_cita_id, p_motivo, p_solicitud, p_cita_uid)`.
- Con el bloqueo global `781342,1` tomado, el mismo que `publicar_agenda`, comprueban que `agenda.id = p_cita_id` sigue siendo la cita `p_cita_uid`. Si no, devuelven `cita_cambiada` y no insertan nada.
- Un reintento con la misma solicitud devuelve `repetida` aunque la agenda se haya renumerado después.
- Probado en secuencia (PGlite) y en una carrera real con publicaciones (PostgreSQL 17, 6 vueltas).
- Las firmas anteriores siguen existiendo para los móviles antiguos.

## Estado con `b44bc87` (W7)
- **D4 resuelto:** con el `permisos.sql` de `b44bc87`, las firmas protegidas tienen permiso y `protege_cita = true`. Probado sin conceder permisos a mano.
- **D5 resuelto:** vincular la ficha que reutiliza un número ya no quita el acceso a nadie. La prueba pasa y se ha quitado la marca `todo`.
- **W7 adoptado:**
  - Con `cerrar-firmas-antiguas.sql` y `permisos.sql`, las cuatro firmas antiguas quedan sin permiso. El móvil antiguo queda bloqueado sin crear ningún cambio.
  - El móvil nuevo sigue moviendo y cancelando, y una agenda vieja da `cita_cambiada`.
  - Crear citas no cambia.
- **W1:** la web tampoco escribe `confirmaciones.cita_uid`. Lo comprueba una prueba sobre la migración y el móvil.
- La coordinación anterior (`2bd83f1`) sigue rechazándose.

## Dependencias del escritorio (historial: D4 y D5 ya resueltas en b44bc87)
- **D4 (necesaria para la protección).** Añadir a la lista de `permisos.sql` estas firmas:
  - `public.equipo_mover(integer, integer, date, time, uuid, uuid)`
  - `public.equipo_cancelar(integer, text, uuid, uuid)`

  Con el `permisos.sql` de `ec957ff` (que va el último) quedan sin permiso. Entonces `agenda_equipo.protege_cita = false` y el móvil vuelve a las firmas sin protección. No se rompe nada, pero la protección queda inactiva. Hay una prueba que lo comprueba.
- **D5 (defecto).** `equipo_vincular` y `equipo_desvincular` borran vínculos por `trabajadora_id`, que es el número al vincular:
  - Tras una renumeración, vincular la ficha que reutiliza el número 1 quita el acceso a quien se vinculó con el 1, aunque ahora sea la 3.
  - Desvincular el 1 también afectaría a esa otra persona.

  No es una fuga de datos, sino una pérdida de acceso. Hay una prueba `todo`. Propuesta: borrar solo por `trabajadora_uid`, o actualizar `trabajadora_id` en `personal_usuarios_revisar` al publicar.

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
