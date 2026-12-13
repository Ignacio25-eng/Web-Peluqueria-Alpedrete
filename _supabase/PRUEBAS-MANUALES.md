# Pruebas manuales imprescindibles para la entrega definitiva

Se hacen en un proyecto Supabase **de pruebas**, con datos **ficticios** y con el contrato v2 y el escritorio E1 instalados (ver `DESPLIEGUE-Y-RECUPERACION.md`). Las automáticas no sustituyen a estas: no usan Supabase real, ni Safari, ni un iPhone o Android físicos.

**Qué ya cubren las pruebas automáticas y qué no.** Cubren en local: concurrencia (PostgreSQL 17 con varias conexiones), idempotencia, reversión, permisos, compatibilidad, historial individual, vínculo por UUID, confirmaciones y cancelaciones desde el enlace, CSP (Edge sin interfaz) y la versión del service worker. **No** cubren, y quedan pendientes de este documento:
- Supabase real: Auth, PostgREST, la `agenda_equipo` real de producción y la reserva pública `reservar_cita` de punta a punta.
- Safari e iOS.
- Instalación y actualización del service worker en un dispositivo.
- Cortes de red reales en iPhone y Android físicos.

Anota en cada una: fecha, dispositivo y versión del sistema, navegador o PWA instalada, resultado (✔/✖) y observaciones. No marques una prueba como hecha sin haberla hecho en el dispositivo.

## A. Sincronización e idempotencia (iPhone con Safari/PWA y Android con Chrome)
| # | Prueba | Resultado esperado |
|---|---|---|
| A1 | Crear una cita con la red activa | «Cita enviada… Pendiente de sincronización». En el historial sale como Pendiente y, cuando el escritorio la recoge, como Sincronizada |
| A2 | Crear una cita y activar el modo avión justo al pulsar Guardar | Formulario bloqueado y botón «Reintentar». Al quitar el modo avión y pulsar Reintentar, aparece **una sola** cita en el escritorio |
| A3 | Mover una cita con una red muy lenta (o cortándola al recibir la respuesta) | No se duplica. Si el servidor la guardó, el móvil lo detecta y cierra la ventana |
| A4 | Pulsar Guardar o «Sí, cancelar» varias veces muy rápido | Una sola operación |
| A5 | Desde el escritorio, marcar un alta como conflicto | La trabajadora recibe **un** aviso («guardada con conflicto»), que no se repite al reabrir la app. En el historial: «Guardada con conflicto · Necesita revisión del salón». La cita sigue en la agenda |
| A6 | Desde el escritorio, rechazar un alta | Aviso «rechazada», distinto del de conflicto. La cita no está en la agenda |
| A7 | Cerrar la ventana con una operación sin confirmar | Aviso «Comprueba la agenda antes de repetirla» |
| A8 | Desde el escritorio, marcar con conflicto un **movimiento** y conservar la hora original | Historial: «Guardada con conflicto», «Nueva hora propuesta: …» y «La cita sigue en la agenda del salón: <hora original>». La cita no se pierde |
| A9 | Desde el escritorio, rechazar una **cancelación** | «Rechazada» y «La cita sigue en la agenda del salón…» |
| A10 | Migración en el proyecto de pruebas **sin** la coordinación | Error «faltan dependencias obligatorias»; nada aplicado. Después, con la coordinación, se aplica sin error |
| A12 | Con la agenda abierta en el móvil, restaurar en el salón una copia que renumere citas y publicar; sin actualizar el móvil, mover o cancelar esa cita | «La agenda del salón ha cambiado…», ninguna otra cita cambia y la agenda se recarga. Requiere D4 (`protege_cita: true`) |
| A13 | Renumerar una trabajadora en el escritorio y reutilizar su número para otra ficha | La primera conserva su historial y la nueva no ve nada. Vincular la nueva no debe quitar el acceso a la primera (hoy falla: D5) |
| A11 | Reversión en el proyecto de pruebas | La consulta final devuelve `restaurada = true`; las citas y los cambios pendientes siguen; el móvil sigue creando citas |

## B. Permisos y privacidad
| # | Prueba | Resultado esperado |
|---|---|---|
| B1 | Dos trabajadoras en dos móviles hacen operaciones | Cada una ve solo las suyas en el historial |
| B2 | El usuario del salón abre el historial | Ve todas, con el nombre de quien las hizo |
| B3 | Cerrar sesión y mirar la pantalla y la vista previa del selector de apps | No queda ningún dato de clientas |
| B4 | Cambiar de cuenta en el mismo móvil | La segunda cuenta no ve avisos, historial ni agenda filtrada de la primera |
| B5 | Bloqueo de 5 minutos: cerrar la app desde el selector, esperar 6 minutos y reabrir | Pide la contraseña («Sesión cerrada por inactividad») |
| B6 | Cambiar la contraseña | Obliga a entrar con la nueva y la anterior deja de valer |
| B7 | En el panel de Auth: *Confirm email* y *Secure email change* | Activados |
| B8 | Tras `vinculo-trabajadoras.sql`: `equipo_vinculos()` desde el salón y entrar con cada trabajadora | Todas vinculadas; cada una ve su historial. Un usuario sin vínculo no ve nada |

## C. Cortes de red y sesión
| # | Prueba | Resultado esperado |
|---|---|---|
| C1 | Modo avión con la agenda abierta | Pie: «Sin conexión… puede no estar al día». Nunca «Agenda al día» |
| C2 | Quitar el modo avión | La agenda se actualiza sola en unos segundos |
| C3 | Abrir la app sin red con una sesión válida (antes del bloqueo) | Mensaje de conexión. Al volver la red entra sin pedir contraseña |
| C4 | Dejar la app en segundo plano más de 1 hora (sin superar el bloqueo, con 30 min y uso intermitente) | La sesión se renueva sin errores |

## D. Funcionalidad y aspecto (diseño aprobado, sin cambios esperados)
| # | Prueba | Resultado esperado |
|---|---|---|
| D1 | Inicio, agenda día/semana, búsqueda de citas y de clientas, catálogo, fichar entrada/salida, resumen mensual | Igual que la versión aprobada |
| D2 | Temas Original, Claro y Oscuro, y los tres tamaños de texto | Igual que la versión aprobada. Las etiquetas nuevas («Guardada con conflicto») se leen bien en los tres temas |
| D3 | Instalar como PWA y publicar una versión nueva | Aparece «Hay una nueva versión» y al actualizar todo funciona (incluido `app.js` nuevo) |
| D4 | Consola del navegador (Safari: Desarrollar › iPhone; Chrome: `chrome://inspect`) | Ningún error de CSP (*Refused to…*) ni de JavaScript |
| D5 | Recordatorio de fichaje con un conflicto pendiente | El aviso de conflicto se lee primero y el recordatorio aparece después |

## E. Web pública (sin cambios esperados)
| # | Prueba | Resultado esperado |
|---|---|---|
| E1 | Reservar una cita desde la web | Funciona como antes |
| E2 | Confirmar y cancelar desde el enlace del recordatorio (`confirmar.html`) | Funciona como antes. En el historial del salón sale como «Confirmación de la clienta» |
