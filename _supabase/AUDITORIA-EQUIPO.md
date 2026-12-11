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

## Segunda revisión (11/12/2026, tarde)

| Gravedad | Hallazgo | Estado |
|---|---|---|
| Alta (previo) | Sin `coordinacion-agendas.sql`, dos altas del móvil en la misma hora se aceptan (`motivo_ocupado` ignora las altas con `cita_id` nulo). Reproducido en secuencia y con 6 conexiones simultáneas en PostgreSQL 17. | Lo corrige la migración de la otra sesión. Desde la tercera revisión es un **requisito obligatorio**: la migración v2 se detiene con un error si falta. |
| Media (previo) | Sin la coordinación, dos `publicar_agenda` simultáneos chocan (`personal_pkey`) | Lo corrige la coordinación (bloqueo global) |
| Media | La CSP permitía scripts en línea | **Corregido:** el script está en `equipo/app.js` y la CSP queda en `script-src 'self'`. Comprobado en Edge (Chromium) sin interfaz gráfica: la app arranca sin violaciones y un script en línea inyectado queda bloqueado. |
| Media | Teléfonos y fichas de clientas accesibles a todas las trabajadoras | Propuesta P2 **aparcada** hasta que Begoña la autorice (`propuestas/`, desactualizada respecto a `agenda_equipo_previa`). El móvil ya muestra sin enlace un teléfono enmascarado. |
| Info | Almacenamiento de la sesión | Ver más abajo |

### Almacenamiento de la sesión (revisado, sin cambios)
- `localStorage` guarda el token de acceso y el de refresco (`equipo_sesion`). También guarda datos no sensibles: tema, tamaño de texto, vista, minutos de bloqueo, la hora de la última actividad y los identificadores opacos de los avisos ya vistos. No hay datos de clientas.
- Alternativas valoradas:
  - `sessionStorage`: igual de expuesto a un XSS y obliga a entrar cada vez que iOS cierra la app.
  - Token solo en memoria: obliga a entrar en cada apertura.
  - Cookie HttpOnly: necesita un servidor propio, que no cabe en GitHub Pages sin coste.
- Conclusión: la amenaza real es el XSS, ahora mitigado con escape, `script-src 'self'` y `connect-src` limitado. La exposición en reposo queda acotada por el bloqueo por inactividad, que borra la sesión al reabrir la app pasado el plazo.
- Recomendación en el panel de Auth: rotación de tokens de refresco activada (viene por defecto) y una caducidad del JWT de 1 hora o menos.
- `style-src` mantiene `'unsafe-inline'` por los atributos `style` de las plantillas. El riesgo es bajo, porque no permite ejecutar código.

## Pendiente (requiere decisión o acceso que esta rama no tiene)

| Gravedad | Riesgo | Recomendación |
|---|---|---|
| **Alta (verificar)** | `mi_trabajadora()` identifica a la trabajadora por **email**. Si en Supabase Auth está desactivada la confirmación del cambio de email, una trabajadora podría cambiar su email (`PUT /auth/v1/user`) por el de una ficha de `personal` que aún no tenga usuario y actuar en su nombre (fichajes, citas). | Lo resuelve `vinculo-trabajadoras.sql` del escritorio (vínculo por `auth.users.id`), probado aquí con el contrato 2. Hasta aplicarlo, mantener activados *Confirm email* y *Secure email change*. |
| Media | Toda trabajadora ve la agenda completa con los teléfonos de las clientas y puede buscar en todas las fichas (`buscar_clientas`, sin límite de frecuencia). Es así por diseño, pero permite enumerar clientas. | Decidir si cada trabajadora debe ver solo su agenda. Valorar un límite de frecuencia o un registro de búsquedas. |
| Media | Los tokens (incluido el de refresco) se guardan en `localStorage`, igual que en Supabase JS. Un XSS permitiría robarlos. | Mitigado con escape y con `script-src 'self'` sin `'unsafe-inline'` (segunda revisión). |
| Baja | GitHub Pages no permite `frame-ancestors` ni cabeceras propias, así que hay riesgo de *clickjacking*. Las acciones delicadas piden dos pasos. | Aceptable. Si se cambia de alojamiento, añadir cabeceras. |
| Baja | La PR añade `.github/workflows/equipo-check.yml` (GitHub Actions) y `main` ya tiene `mantener-supabase.yml`. Contradice la restricción «No utilizar GitHub Actions». | No se ha borrado: lo decide la propietaria. Las pruebas se ejecutan en local con `node --test`. |
| Baja | La longitud mínima y las reglas de contraseña dependen de la configuración de Auth. | Comprobar en el panel que coinciden con los 12 caracteres que pide la app. |
| Info | Producción podría diferir de `esquema.sql`. Según la nota de la otra sesión, ya difiere en `reservar_cita`, función que esta migración no toca. | Validar la migración en un proyecto de pruebas creado desde una copia del esquema real. |

## Web pública y reservas de las clientas

- No se modifica ningún archivo de la web (`index.html`, `confirmar.html`, `vista-previa/`). Los cambios están en `equipo/` y en `_supabase/` (que no se publica).
- La migración no toca `reservar_cita`, `reservas` ni `disponibilidad_cita`. El disparador nuevo de `cambios` no altera las respuestas de las clientas desde `confirmar.html` (probado) ni `escritorio_reservar` (probado, también su idempotencia).

## Tercera revisión (11/12/2026)

| Corrección | Detalle |
|---|---|
| Dependencias obligatorias | La migración comprueba funciones, columnas y las marcas de `coordinacion-agendas.sql`. Si falta algo, `raise exception` (55000) y nada cambia (una transacción; `notify` dentro) |
| Mejoras de producción conservadas | `agenda_equipo` ya no se reescribe: la vigente pasa intacta a `agenda_equipo_previa` y se guarda con sus permisos en `equipo_contrato2_respaldo` (RLS sin políticas). Una prueba comprueba que ninguna otra función de `public` cambia |
| Reversión segura | Restaura la definición y los permisos guardados, verifica que coinciden y se niega si falta el respaldo. No borra datos |
| `search_path = ''` | En las nueve funciones nuevas (probado) |
| Idempotencia | Misma solicitud con otros datos → `solicitud_distinta`, nunca un éxito |
| Estados | Un único vocabulario. `conservada_conflicto` es un alias de `conflicto` en el móvil; `conservada` y `rechazado` se derivan del estado oficial; `cita_actual` en mover/cancelar |
| Cierre de sesión | `salir()` borra también el historial, la operación incierta, los fichajes, la agenda pintada, los resultados y los avisos guardados de la cuenta anterior |

### Exposición residual de tokens (sin servidor propio ni coste)
- Los tokens siguen en `localStorage`. Lo mitigan:
  - la CSP `script-src 'self'`;
  - el escape de todo dato del servidor;
  - el bloqueo por inactividad;
  - el cierre de sesión local en Auth.
- Un XSS o el acceso físico a un móvil desbloqueado podrían leerlos.
- Recomendaciones en el panel de Auth: JWT de 1 hora o menos y rotación de refresco activada.
- No hay alternativa gratuita mejor sin un servidor intermedio.

## Integración con la identidad permanente (escritorio ec957ff, 11/12/2026)

| Corrección | Detalle |
|---|---|
| Dependencias | Exige `personal.uid`, `agenda.uid`, `cambios.cita_uid` y el disparador `cambios_identidad_cita`. Con la coordinación anterior (`2bd83f1`) se detiene (probado) |
| Autoría del historial | `cambios.autor_uid` (identidad de la ficha, tomada del vínculo de la cuenta) y `cambios.autor_cuenta`. Nunca el número. Lo anterior a la migración solo lo ve el salón |
| Agenda desactualizada | Firmas con `p_cita_uid` que comprueban la identidad con el bloqueo global; `cita_cambiada` si el número ya es otra cita. Reintentos idempotentes también tras renumerar |
| Móvil | Envía `cita_uid` si `protege_cita`; bloquea y recarga con `cita_cambiada`; avisos vistos por cuenta de Auth (W4) |
| Prueba corregida | La prueba de `salir()` buscaba `\n}\n` en un archivo CRLF y comprobaba el archivo entero; ahora localiza la función |

Dependencias del escritorio: **D4**, añadir las dos firmas protegidas a `permisos.sql`; **D5**, `equipo_vincular`/`equipo_desvincular` borran por número. Detalle en `NOTAS-COORDINACION-ESCRITORIO.md`.

## Pruebas (integración ec957ff, 11/12/2026)

| Batería | Resultado | Entorno |
|---|---|---|
| `equipo/tests/check.cjs` | 52 superadas | Node 26 |
| `equipo/tests/navegador.cjs` | 3 superadas | jsdom 26 |
| `contrato-sincronizacion.test.mjs` | 59 superadas y 2 `todo` (email sin vínculo; D5) | PGlite 0.3.14 con los archivos de `ec957ff`, dos escenarios |
| `concurrencia.test.mjs` | 12 superadas | PostgreSQL 17.5 local, varias conexiones |
| `propuesta-clientas.test.mjs` | 2 superadas (P2 aparcada) | PGlite |
| CSP en Edge sin interfaz | Script ejecutado, 0 violaciones | Edge |

Total: 130 pruebas, 128 superadas, 0 fallidas, 0 omitidas y 2 `todo`.

**No probado** (no se da por superado):
- Supabase real y producción.
- Safari e iOS.
- La instalación y actualización del service worker en un dispositivo.
- iPhone y Android físicos.
- El escritorio real (C#/SQLite) aplicando `cita_uid`. Lo prueba su propia batería, no esta.
## Pruebas (tercera revisión, 11/12/2026)

| Batería | Resultado | Entorno |
|---|---|---|
| `equipo/tests/check.cjs` | 50 superadas, 0 fallidas, 0 omitidas | Node 26 |
| `equipo/tests/navegador.cjs` | 3 superadas | jsdom 26, Supabase simulado |
| `contrato-sincronizacion.test.mjs` | 47 superadas, 1 `todo` (riesgo del email sin vínculo; la misma prueba pasa con el vínculo) | PGlite 0.3.14, dos escenarios: coordinación; y coordinación + producción simulada + vínculo + permisos |
| `concurrencia.test.mjs` | 11 superadas | PostgreSQL 17.5 local, varias conexiones |
| `propuesta-clientas.test.mjs` | 2 superadas (P2 aparcada) | PGlite |
| CSP en Edge sin interfaz | Script ejecutado, 0 violaciones | Edge (Chromium) |

Archivos del escritorio usados (solo lectura): `fix/agenda-concurrencia-escritorio` en 2bd83f1 y `esquema.sql` de su `main` (84b71a7).

**Simulación:** `pruebas/simulacion-produccion.sql` es una `agenda_equipo` sintética. Producción **no** se ha leído.

**No probado** (no se da por superado):
- Supabase real: Auth, PostgREST, las definiciones reales de producción y `reservar_cita` de punta a punta.
- Safari e iOS.
- La instalación y actualización del service worker en un dispositivo.
- iPhone y Android físicos.

Ver `PRUEBAS-MANUALES.md`.
