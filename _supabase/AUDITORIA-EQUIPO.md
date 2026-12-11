# Auditoría de Equipo (PR #11) · 11 de diciembre de 2026

Alcance: `equipo/` (móvil de las trabajadoras), las funciones de Supabase que usa (`esquema.sql` de la app del salón, solo lectura) y su efecto sobre la web pública (`index.html`, `confirmar.html`). Sin acceso a producción: nada se ha consultado ni modificado en Supabase real. Pruebas con datos ficticios.

## Corregido en esta rama

| Gravedad | Problema | Corrección |
|---|---|---|
| Alta | El cliente de la PR leía `resultados`/`rechazado`, que `agenda_equipo` no devuelve. Además, «resultado no vacío = rechazo» habría mostrado como rechazadas citas que el escritorio conserva con un conflicto. | Contrato 2 con estados explícitos (`CONTRATO-SINCRONIZACION.md`). El servidor nunca marca como rechazada una cita conservada. |
| Alta | Crear, mover y cancelar no eran idempotentes. Tras perder la respuesta, repetir la operación podía duplicar la cita. | Clave de solicitud en el servidor y en el cliente, comprobación en el historial, reintento seguro con la misma solicitud y formulario bloqueado. Nunca se reintenta solo. |
| Alta | El bloqueo por inactividad no se cumplía si iOS cerraba la app en segundo plano: al reabrirla, la sesión se restauraba sin contraseña. | La hora de la última actividad se guarda y se comprueba al arrancar. |
| Media | `AbortSignal.timeout` no existe en Safari de iOS 15: allí cada petición fallaba como «sin conexión». | Alternativa con `AbortController`. |
| Media | Un 401 por un token caducado en el servidor (o por el reloj del móvil) cerraba la sesión aunque el token de refresco fuera válido. | Una renovación y una repetición. Un 401 significa que el servidor no ejecutó nada, así que también es seguro en escrituras. |
| Media | Tras un fallo de red, el pie podía volver a decir «Agenda al día» con datos antiguos. | Aviso persistente «puede no estar al día», con la hora de la última descarga, y sin conexión también. |
| Media | Al arrancar sin red con una sesión válida se pedía la contraseña y no se reintentaba. | La sesión se conserva y se reintenta al volver la conexión. |
| Media | El recordatorio de fichaje tapaba los avisos de conflicto. | Prioridad de los avisos: el recordatorio se muestra después. |
| Baja | Los errores mostraban el texto técnico del servidor. | Mensajes genéricos por tipo de error. |
| Baja | Colores, horas e identificadores publicados se insertaban en HTML sin validar. | Validación y escape (defensa en profundidad). |
| Baja | No había CSP. | CSP en `<meta>`: conexiones solo a Supabase, sin scripts externos, `object-src 'none'`, `base-uri 'none'`, además de `referrer no-referrer`. |
| Baja | Se consultaba el estado del fichaje cada minuto, también sin conexión. | Cada 5 minutos y nunca sin conexión. Las lecturas tienen un único reintento ante 502/503/504. |
| Baja | Errores menores: la búsqueda de clientas fallaba con la ventana cerrada, la tecla Espacio no abría las citas y `btnSalir` recibía el evento como mensaje. | Corregidos. |

## Pendiente (requiere decisión o acceso que esta rama no tiene)

| Gravedad | Riesgo | Recomendación |
|---|---|---|
| **Alta (verificar)** | `mi_trabajadora()` identifica a la trabajadora por **email**. Si en Supabase Auth está desactivada la confirmación del cambio de email, una trabajadora podría cambiar su email (`PUT /auth/v1/user`) por el de una ficha de `personal` que aún no tenga usuario y actuar en su nombre (fichajes, citas). | Comprobar en el panel: *Confirm email* y *Secure email change* activados (el hook `no_enviar_correos` impide completar el cambio). A largo plazo, vincular `personal` con `auth.users.id`. Es un cambio del repositorio del escritorio. |
| Media | Toda trabajadora ve la agenda completa con los teléfonos de las clientas y puede buscar en todas las fichas (`buscar_clientas`, sin límite de frecuencia). Es así por diseño, pero permite enumerar clientas. | Decidir si cada trabajadora debe ver solo su agenda. Valorar un límite de frecuencia o un registro de búsquedas. |
| Media | Los tokens (incluido el de refresco) se guardan en `localStorage`, igual que en Supabase JS. Un XSS permitiría robarlos. | Mitigado con escape y CSP. Para endurecerlo más, mover el script a un archivo `.js` y quitar `'unsafe-inline'`. |
| Baja | GitHub Pages no permite `frame-ancestors` ni cabeceras propias, así que hay riesgo de *clickjacking*. Las acciones delicadas piden dos pasos. | Aceptable. Si se cambia de alojamiento, añadir cabeceras. |
| Baja | La PR añade `.github/workflows/equipo-check.yml` (GitHub Actions) y `main` ya tiene `mantener-supabase.yml`. Contradice la restricción «No utilizar GitHub Actions». | No se ha borrado: lo decide la propietaria. Las pruebas se ejecutan en local con `node --test`. |
| Baja | La longitud mínima y las reglas de contraseña dependen de la configuración de Auth. | Comprobar en el panel que coinciden con los 12 caracteres que pide la app. |
| Info | Producción podría diferir de `esquema.sql`. Según la nota de la otra sesión, ya difiere en `reservar_cita`, función que esta migración no toca. | Validar la migración en un proyecto de pruebas creado desde una copia del esquema real. |

## Web pública y reservas de las clientas

- No se modifica ningún archivo de la web (`index.html`, `confirmar.html`, `vista-previa/`). Los cambios están en `equipo/` y en `_supabase/` (que no se publica).
- La migración no toca `reservar_cita`, `reservas` ni `disponibilidad_cita`. El disparador nuevo de `cambios` no altera las respuestas de las clientas desde `confirmar.html` (probado) ni `escritorio_reservar` (probado, también su idempotencia).

## Pruebas

| Batería | Resultado (11/12/2026) | Entorno |
|---|---|---|
| `equipo/tests/check.cjs` | 45 superadas, 0 fallidas, 0 omitidas | Node 26, sin dependencias |
| `equipo/tests/navegador.cjs` | 3 superadas | jsdom 26 con un Supabase simulado en memoria |
| `_supabase/pruebas/contrato-sincronizacion.test.mjs` | 22 superadas (11 con el esquema base y 11 con `coordinacion-agendas.sql`) | PGlite 0.3.14 (PostgreSQL 17 en WASM) con datos ficticios |

**No probado** (no se da por superado):

- un Supabase real (Auth, PostgREST, sobrecargas resueltas por PostgREST, `notify pgrst`);
- concurrencia real entre varias conexiones, porque PGlite usa una sola (la cubre el índice único `cambios_solicitud`);
- Safari de iPhone y Chrome de Android físicos, la instalación PWA y la actualización del service worker.

### Pruebas manuales recomendadas (proyecto de pruebas, datos ficticios)

1. Crear una cita y cortar la red justo al pulsar Guardar. Debe aparecer «Reintentar» y, al recuperar la red, crearse una sola cita.
2. Mover una cita con modo avión activado al recibir la respuesta. Al volver, debe figurar una sola vez.
3. Desde el escritorio, marcar un cambio con `{"v":2,"estado":"conflicto"}`. La trabajadora debe recibir un solo aviso y verlo en el historial como «Guardada con conflicto».
4. Dos trabajadoras en dos móviles: cada una ve solo su historial. El usuario del salón ve todo.
5. Bloqueo de 5 minutos: cerrar la app desde el selector de apps, esperar 6 minutos y reabrir. Debe pedir la contraseña.
6. iOS 15 (si hay un dispositivo disponible): la agenda carga.
