# Despliegue ordenado y recuperación · Contrato de sincronización 2

Para la propietaria y para quien despliegue el escritorio. Nada de esto se ha ejecutado contra Supabase real: cada paso indica quién lo autoriza.

## 1. Compatibilidad entre versiones

Las piezas:
- **Servidor**: S0 = `esquema.sql` sin corregir; S1 = S0 + `coordinacion-agendas.sql`; S2 = S1 + contrato 2.
- **Móvil**: M0 = `main` publicado; M1 = esta rama.
- **Escritorio**: E0 = actual (texto libre en `resultado`); E1 = formato 2 (lo adapta la otra sesión).

| Combinación | Resultado | Cómo se ha comprobado |
|---|---|---|
| M0 con S1 o S2 | Funciona igual que hoy: firmas antiguas, sin idempotencia. M0 no lee `resultados`. | Pruebas SQL de firmas antiguas y lectura del código de `main` |
| M1 con S0 o S1 | Funciona sin las novedades: sin `contrato`, usa las firmas antiguas y bloquea el reenvío incierto. El historial muestra «no disponible». | `check.cjs` (contrato 1) |
| M1 con S2 | Todo: estados, idempotencia, historial y avisos | PGlite, PostgreSQL 17 con concurrencia, jsdom |
| E0 con S2 | Funciona. Sus textos salen como `conflicto` (si la cita sigue en la agenda) o `indeterminada`; nunca como `rechazada`. | PGlite |
| E1 con S0 o S1 | Funciona: el JSON queda como texto. Al migrar a S2, los cambios ya aplicados se clasifican bien. | PGlite («escritorio con formato 2 antes de migrar») |
| E1 con S2 | Todo | PGlite y PostgreSQL 17 |
| Cualquiera con **S0** | ⚠ Dos altas del móvil en la misma hora se aceptan hasta que el escritorio las recoge, y dos escritorios publicando a la vez chocan. Son **defectos previos**, ajenos al contrato 2. | PostgreSQL 17 (pruebas `todo`) y reproducción en secuencia |
| S2 revertido (§4) | M1 vuelve al comportamiento de S1. E1 sigue funcionando. | PostgreSQL 17 («Reversión») |

Conclusión: **ningún orden de actualización rompe el servicio**, pero el contrato 2 debe aplicarse sobre S1, no sobre S0. La migración avisa con `WARNING` si detecta S0.

## 2. Antes de empezar
1. Autorización expresa de la propietaria para cada paso que toque Supabase o GitHub Pages.
2. Comprobar en el panel de Auth que *Confirm email* y *Secure email change* están activados (riesgo de suplantación pendiente de la vinculación por `auth.users.id`).
3. Copia de seguridad del proyecto. En el plan gratuito no hay copias automáticas descargables, así que se exportan a CSV desde el panel (*Table editor → Export*) `cambios`, `agenda`, `personal`, `reservas`, `fichajes` y `confirmaciones`. Hay que guardarlas fuera del repositorio: contienen datos personales.
4. Guardar las definiciones actuales: en el SQL Editor, `select pg_get_functiondef('public.agenda_equipo(date,date)'::regprocedure);` y lo mismo para `motivo_ocupado`, `publicar_agenda`, `equipo_crear`, `equipo_mover` y `equipo_cancelar`. Sirven para la recuperación del §4.

## 3. Orden de despliegue
| Paso | Qué | Dónde | Comprobación |
|---|---|---|---|
| 1 | Crear un proyecto Supabase **de pruebas** (gratuito) con `esquema.sql` + `coordinacion-agendas.sql` + `permisos.sql` + `2026-12-11-equipo-contrato-sincronizacion.sql`, y datos ficticios | Pruebas | La migración no da `WARNING` |
| 2 | Probar M1 y E1 contra ese proyecto (`PRUEBAS-MANUALES.md`, bloque A) | Pruebas | Todo ✔ |
| 3 | Producción: `coordinacion-agendas.sql` (si no está ya) y después `permisos.sql`, según el procedimiento de la otra sesión | Producción | Su comprobación `comprobar-coordinacion.sql` |
| 4 | Producción: `2026-12-11-equipo-contrato-sincronizacion.sql` en una sola ejecución (va en una transacción) | Producción | Sin `WARNING`. `select public.agenda_equipo(current_date, current_date)` con una trabajadora devuelve `"contrato": 2` |
| 5 | Si después se vuelve a ejecutar `permisos.sql`, repetir el bloque 8 (`grant`) de la migración | Producción | El móvil no recibe 404/403 en `equipo_operaciones` |
| 6 | Fusionar y publicar M1 (GitHub Pages) | GitHub | Perfil › «Información de la aplicación» muestra v1.2. El aviso de nueva versión aparece en los móviles instalados. |
| 7 | Instalar E1 en el ordenador del salón | Salón | Un conflicto forzado se ve como «Guardada con conflicto» en el móvil |
| 8 | Vigilar 48 h: Perfil › Sincronización en dos móviles y `select estado_sync, count(*) from cambios where creado > now() - interval '2 days' group by 1;` | Producción | Sin `indeterminada` inesperadas |

Se puede parar en cualquier paso: cada combinación intermedia es compatible (§1).

## 4. Recuperación ante fallos
| Síntoma | Causa probable | Acción |
|---|---|---|
| La migración falla a mitad | — | Va en una transacción: no queda nada aplicado. Corregir y repetir. |
| El móvil da «Esta función todavía no está disponible» (404 `PGRST202`) | PostgREST no ha recargado las funciones | `notify pgrst, 'reload schema';` o reiniciar la API desde el panel |
| 403 en `equipo_operaciones` o `agenda_equipo` | Se volvió a ejecutar `permisos.sql` | Repetir el bloque 8 de la migración |
| Muchos cambios en `indeterminada` | El escritorio aún envía texto libre o no conserva `web_id` | No es un fallo de datos: actualizar el escritorio a E1. Para reclasificar, el escritorio reenvía esos `id` en `aplicados`. |
| Error grave en el contrato 2 (servidor) | — | Ejecutar `2026-12-11-equipo-contrato-sincronizacion-revertir.sql`. Conserva columnas y datos; M1 vuelve al modo compatible sin publicar nada. |
| Error grave en M1 (móvil) | — | Revertir el commit en GitHub Pages. M0 funciona con S2 (§1). Los móviles instalados toman la versión anterior al abrirse con red (el service worker consulta la red primero). |
| Error grave en E1 | — | Volver a E0. S2 lo admite. |
| Sospecha de citas duplicadas | — | `select solicitud, count(*) from cambios where solicitud is not null group by 1 having count(*) > 1;` debe devolver 0 filas (lo garantiza el índice único). Duplicados sin `solicitud` vienen de M0 o de S0/S1. |

Nunca hay que borrar a mano filas de `cambios` ni citas marcadas como conflicto: se resuelven en la agenda del escritorio.
