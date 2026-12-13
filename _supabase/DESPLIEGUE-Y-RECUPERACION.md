# Despliegue ordenado y recuperación · Contrato de sincronización 2

Para la propietaria y para quien despliegue el escritorio. Nada de esto se ha ejecutado contra Supabase real: cada paso indica quién lo autoriza.

## 1. Orden definitivo de las migraciones (unificado con el escritorio)

| # | Archivo | Repositorio | Notas |
|---|---|---|---|
| 0 | Migraciones ya aplicadas en producción (`agenda_equipo_resultados_propios`, `fix_pending_booking_occupancy`, `serialize_booking_limits_and_confirmation_requests`, `split_public_catalog_rls_by_operation`, `harden_helper_function_search_paths_and_rls_performance`) | — | No se repiten ni se tocan |
| 1 | `coordinacion-agendas.sql` (escritorio `ec957ff` o posterior, con `uid`/`cita_uid`) | Escritorio | **Obligatoria.** Sin ella, o con una versión sin identidades, el contrato 2 se detiene con un error |
| 2 | `_supabase/2026-12-11-equipo-contrato-sincronizacion.sql` | Web | Una transacción. Se puede repetir |
| 3 | `vinculo-trabajadoras.sql` | Escritorio | Vínculo de la cuenta de Auth con la identidad permanente de la ficha. Después, el salón vincula con `equipo_vincular` |
| 4 | `permisos.sql` (escritorio `b44bc87` o posterior) | Escritorio | Siempre el último. Concede las firmas protegidas (D4 resuelto): `agenda_equipo.protege_cita = true` |
| 5 | **Más tarde, opcional:** `cerrar-firmas-antiguas.sql` y después `permisos.sql` | Escritorio | Retira las firmas de mover y cancelar sin `p_cita_uid` (W7). Ver «Cuándo cerrar las firmas antiguas» |

### Cuándo cerrar las firmas antiguas
1. Publicar el móvil de esta rama (`app.js?v=10`), que envía `p_cita_uid` cuando `protege_cita = true`.
2. Esperar a que todos los móviles instalados se hayan actualizado (aviso «Hay una nueva versión»). Comprobación: en los cambios recientes de `mover` y `cancelar` del móvil, la columna `solicitud` y `cita_uid` deben estar rellenas. Un móvil antiguo no envía `solicitud`.
3. Con autorización, ejecutar `cerrar-firmas-antiguas.sql` y después `permisos.sql`. El cierre se mantiene en cada ejecución posterior de `permisos.sql`.
4. Efecto: un móvil antiguo recibe «permiso denegado» al mover o cancelar, no modifica ninguna cita y tiene que recargarse. Crear citas, fichar y la web no cambian. El móvil nuevo sigue funcionando. Probado en local.
5. Deshacer: `drop table public.equipo_firmas_protegidas;` y `permisos.sql`.

Mientras no se cierren, un móvil antiguo con la agenda vieja tras una restauración que renumere citas puede pedir el cambio sobre otra cita. Es el riesgo que elimina el cierre.

⚠ **Dependencia pendiente del escritorio:** `coordinacion-agendas.sql` redefine `motivo_ocupado`, `equipo_crear`, `equipo_mover`, `equipo_cancelar`, `publicar_agenda` y `responder_confirmacion`. Antes de aplicarla en producción, el escritorio debe comprobar que no deshace `fix_pending_booking_occupancy` ni `serialize_booking_limits_and_confirmation_requests` (comparar con `pg_get_functiondef` de producción). El contrato 2 no redefine ninguna de esas funciones: solo delega en ellas.

## 2. Compatibilidad entre versiones

- **Servidor**: S1 = producción + coordinación; S2 = S1 + contrato 2 (+ vínculo + permisos); S2r = S2 revertido.
- **Móvil**: M0 = `main` publicado; M12 = PR #12 (`conservada_conflicto`); M1 = esta rama (PR #11).
- **Escritorio**: E0 = texto libre en `resultado`; E1 = formato 2 (`aplicados[].resultado = {"v":2,…}`).

| Combinación | Resultado | Comprobado en |
|---|---|---|
| M0 con S1, S2 o S2r | Igual que hoy: firmas antiguas, sin idempotencia. No lee `resultados` | Pruebas SQL de firmas antiguas |
| M12 con S2 | Funciona; `conflicto` se ve como «conservada con conflicto» gracias a `conservada`, y `rechazada` como rechazada. **Pero `indeterminada` la mostraría como «Sincronizada»**: no publicar M12 sin adoptar la función de estados de M1 | Lectura del código de la PR #12 |
| M1 con S1 o S2r | Sin `contrato`: firmas antiguas y bloqueo del reenvío incierto. Lee los `resultados` de producción (`conservada` → conflicto; nunca «rechazada» sin estado oficial) | `check.cjs` |
| M1 con S2 | Todo: estados, idempotencia, historial, avisos | PGlite, PostgreSQL 17, jsdom, Edge |
| E0 con S2 | Sus textos salen como `conflicto` (si la cita sigue) o `indeterminada`, nunca `rechazada` | PGlite |
| E1 con S1 o S2r | El JSON queda como texto; al (re)aplicar S2 se clasifica bien | PGlite |
| E1 con S2 | Todo | PGlite y PostgreSQL 17 |

Conclusión: ningún orden de actualización entre servidor, móvil y escritorio rompe el servicio, siempre que el servidor respete el orden del §1. La migración ya no se puede aplicar sin la coordinación.

## 3. Antes de empezar
1. Autorización expresa de la propietaria para cada paso que toque Supabase o GitHub Pages.
2. Panel de Auth: *Confirm email* y *Secure email change* activados (defensa adicional aunque llegue el vínculo por UUID).
3. **Copia de seguridad completa.** Los CSV de unas pocas tablas **no** son una copia completa: no incluyen funciones, políticas, permisos, disparadores, secuencias ni `auth.users`. En el plan gratuito, la copia completa se hace con `pg_dump` (gratuito) usando la cadena de conexión del proyecto, por ejemplo `pg_dump --schema=public --schema=auth -Fc` más un `pg_dump --schema-only` legible. Se guarda fuera del repositorio: contiene datos personales. Los CSV pueden servir como copia rápida adicional de datos, nunca como única copia.
4. Guardar las definiciones actuales (solo lectura): `pg_get_functiondef` de `agenda_equipo`, `motivo_ocupado`, `publicar_agenda`, `equipo_crear`, `equipo_mover` y `equipo_cancelar`. La migración ya guarda `agenda_equipo` en `equipo_contrato2_respaldo`, pero conviene tener copia propia.

## 4. Despliegue
| Paso | Qué | Dónde | Comprobación |
|---|---|---|---|
| 1 | Proyecto Supabase **de pruebas** (gratuito) con el orden del §1 y datos ficticios | Pruebas | La migración termina sin error |
| 2 | Probar M1 y E1 contra ese proyecto (`PRUEBAS-MANUALES.md`) | Pruebas | Todo ✔ |
| 3 | Producción: `coordinacion-agendas.sql` tras la revisión del ⚠ del §1 | Producción | `comprobar-coordinacion.sql` del escritorio |
| 4 | Producción: contrato 2 en una sola ejecución | Producción | Sin error. `select public.agenda_equipo(current_date, current_date)` con una trabajadora devuelve `"contrato": 2` **y** las claves que ya devolvía antes |
| 5 | Producción: `vinculo-trabajadoras.sql` y `permisos.sql` | Producción | `equipo_vinculos()` sin casos ambiguos; el móvil no recibe 403 |
| 6 | Fusionar y publicar M1 | GitHub | Perfil › «Información de la aplicación»; aviso de nueva versión en los móviles |
| 7 | Instalar E1 en el ordenador del salón | Salón | Un conflicto forzado se ve como «Guardada con conflicto» |
| 8 | Vigilar 48 h: `select estado_sync, count(*) from cambios where creado > now() - interval '2 days' group by 1;` | Producción | Sin `indeterminada` inesperadas |

## 5. Recuperación
| Síntoma | Acción |
|---|---|
| La migración se detiene con «faltan dependencias obligatorias» | No se ha aplicado nada. Aplicar lo que indica el detalle del error (normalmente `coordinacion-agendas.sql`) y repetir |
| La migración falla por otro motivo | Va en una transacción: no queda nada aplicado. Corregir y repetir |
| 404 `PGRST202` en el móvil | `notify pgrst, 'reload schema';` o reiniciar la API desde el panel |
| 403 en `equipo_operaciones` o `agenda_equipo` | Volver a ejecutar `permisos.sql` del escritorio (incluye las firmas nuevas) |
| Muchas `indeterminada` | El escritorio aún envía texto libre o no conserva `web_id`: actualizar a E1 y reenviar esos `id` en `aplicados` |
| `protege_cita: false` en `agenda_equipo` | Falta D4 en `permisos.sql`. Hasta que el escritorio lo añada, se puede conceder a mano `grant execute` de las dos firmas con `p_cita_uid` a `authenticated`, pero se perderá la próxima vez que se ejecute `permisos.sql` |
| El móvil dice «La agenda del salón ha cambiado…» | Es la protección: el número de la cita ya es otra cita (copia restaurada o renumerada). No se ha tocado nada. Basta con actualizar la agenda y repetir |
| Error grave del contrato 2 | `2026-12-11-equipo-contrato-sincronizacion-revertir.sql`. Restaura la `agenda_equipo` de producción **idéntica** (definición y permisos guardados, comprobados antes de confirmar), quita lo añadido y **no borra datos**: citas, reservas, cambios pendientes, resultados y columnas nuevas se conservan. Si falta el respaldo, se niega y no cambia nada. Verificación: la consulta del final del script debe devolver `restaurada = true` |
| Tras revertir | M0, M12 y M1 funcionan (M1 vuelve al modo compatible sin publicar nada). E0 y E1 funcionan. Se puede volver a aplicar el contrato 2 más tarde |
| Error grave en M1 | Revertir el commit en GitHub Pages; M0 funciona con S2 |
| Error grave en E1 | Volver a E0; S2 lo admite |
| Sospecha de duplicados | `select solicitud, count(*) from cambios where solicitud is not null group by 1 having count(*) > 1;` → 0 filas (índice único) |

No hay que borrar a mano filas de `cambios` ni citas marcadas con conflicto: se resuelven en la agenda del escritorio.
