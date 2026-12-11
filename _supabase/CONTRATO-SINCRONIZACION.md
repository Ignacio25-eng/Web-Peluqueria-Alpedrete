# Contrato de sincronización 2 · Equipo (móvil) ↔ Supabase ↔ app del salón (escritorio)

Estado: **preparado y probado en PostgreSQL local (PGlite) con datos ficticios. No aplicado en ningún proyecto.**
Migración: `_supabase/2026-12-11-equipo-contrato-sincronizacion.sql` (no se publica en GitHub Pages porque la carpeta empieza por `_`).

## 1. Estados de un cambio del móvil

| Estado | Cuándo | Qué ve la trabajadora | ¿Revisión del salón? |
|---|---|---|---|
| `pendiente` | `cambios.aplicado = false` | «Pendiente de sincronización» | No |
| `sincronizada` | aplicado con `resultado = ''` o con `{"v":2,"estado":"sincronizada"}` | «Sincronizada» | No |
| `conflicto` | aplicado y **conservado** en la agenda, con un aviso | «Guardada con conflicto» | **Sí** |
| `rechazada` | aplicado como `{"v":2,"estado":"rechazada"}` y **no** conservado | «Rechazada» | No (es definitivo) |
| `indeterminada` | aplicado con un texto antiguo (sin el formato 2) y sin pruebas de que se conservó, o con un estado desconocido | «Sin confirmar» | **Sí** |

Reglas que aplica el servidor (disparador `cambios_estado_sync`, función `interpretar_resultado`):

1. Un resultado no vacío **ya no significa rechazo**.
2. Nunca se muestra como `rechazada` un cambio que sigue en la agenda publicada. Si el escritorio envía `rechazada` y la cita está en la agenda (`agenda.web_id = cambios.id` al crear, misma trabajadora/fecha/horas al mover, estado `cancelada`/`confirmada`), el servidor lo guarda como `conflicto`.
3. Nunca se muestra como `sincronizada` sin `resultado = ''` o sin un `sincronizada` expreso.
4. Los textos antiguos no se enseñan en el móvil (pueden ser técnicos). Solo se enseña `mensaje` del formato 2.

## 2. Qué debe enviar el escritorio

Nada cambia en la llamada: el escritorio sigue enviando en `publicar_agenda` la lista `aplicados` con `id` y `resultado`. Solo cambia el **contenido** de `resultado`:

```jsonc
"aplicados": [
  { "id": "<uuid del cambio>", "resultado": "" },   // aplicado tal cual → sincronizada
  { "id": "<uuid>", "resultado": "{\"v\":2,\"estado\":\"conflicto\",\"mensaje\":\"Coincide con una ausencia: revisar\"}" },
  { "id": "<uuid>", "resultado": "{\"v\":2,\"estado\":\"rechazada\",\"mensaje\":\"La trabajadora ya no está en la agenda\"}" }
]
```

- `resultado` es un **texto** que contiene JSON (la columna sigue siendo `text`): `{"v":2,"estado":"sincronizada|conflicto|rechazada","mensaje":"…"}`.
- `conflicto`: el escritorio **conservó** la cita o el cambio, pero lo marcó para revisar (⚠). Es lo que debe usarse siempre que la cita quede en la agenda. Nunca descartes automáticamente una cita aceptada por un conflicto.
- `rechazada`: el cambio **no** está en la agenda del escritorio y no se va a aplicar.
- `mensaje`: opcional, como mucho 200 caracteres, en español, para la trabajadora. **Sin** teléfonos, apellidos ni datos técnicos. El servidor lo recorta y quita saltos de línea.
- Al crear, conserva `web_id = <uuid del cambio>` en la cita publicada: es la prueba de que se conservó.
- Para corregir más tarde un estado, vuelve a enviar el mismo `id` en `aplicados` con otro `resultado`: el estado se recalcula.
- Compatibilidad: un escritorio antiguo que siga enviando textos libres funciona; sus cambios salen como `conflicto` (si la cita sigue en la agenda) o `indeterminada`.

Esto funciona con el `publicar_agenda` actual **y** con el de `coordinacion-agendas.sql` (control de versión de la agenda): la migración no redefine `publicar_agenda`.

## 3. Idempotencia en el móvil (no requiere cambios en el escritorio)

- Sobrecargas nuevas: `equipo_crear(…, p_solicitud uuid)`, `equipo_mover(…, p_solicitud uuid)` y `equipo_cancelar(p_cita_id, p_motivo, p_solicitud uuid)`. Delegan en las funciones existentes, así que sus comprobaciones y bloqueos (incluido el global `781342,1` de la coordinación) son los mismos.
- La misma solicitud del mismo autor devuelve `{"ok":true,"repetida":true,…}` sin crear otro cambio. Una solicitud ajena o de otro tipo devuelve un error genérico.
- `cambios.solicitud` tiene un índice único. El escritorio puede ignorar la columna.
- El móvil usa las firmas nuevas solo si `agenda_equipo` devuelve `"contrato": 2`. Contra un servidor sin migrar sigue usando las firmas antiguas.

## 4. Historial y permisos

`equipo_operaciones(p_dias)` (de 1 a 31 días, 14 por defecto; como mucho 50 filas) y `agenda_equipo(...).resultados`:

| Usuario | Ve | No ve |
|---|---|---|
| **Trabajadora** (`personal.email` = su usuario) | Solo los cambios con `autor_id` = su trabajadora: tipo, fechas, hora, nombre de pila de la clienta, estado, nota del salón y si necesita revisión. | Cambios de otras trabajadoras, del salón, de las clientas y del escritorio. Teléfonos, apellidos y textos técnicos. |
| **Administrador del salón** (`salon_usuarios`) | Todos los cambios del móvil y de los enlaces de las clientas, con el nombre del autor. Además conserva su acceso completo a las tablas desde la app de escritorio (políticas `salon_todo`). | Las reservas que hace el propio escritorio (`autor_nombre = 'Escritorio'`): esas se gestionan en el escritorio. |
| Sin acceso o anónimo | Nada: `equipo_autor()` lanza `42501` y `anon` no tiene permiso de ejecución. | — |

Una trabajadora no puede leer `cambios` directamente (RLS `salon_todo`), ni publicar, ni darse de alta en `salon_usuarios`, ni ejecutar las funciones internas (`interpretar_resultado`, `cambio_conservado`, `equipo_solicitud_previa`). Todo esto está comprobado en las pruebas.

## 5. Despliegue y recuperación

Procedimiento completo, matriz de compatibilidad y recuperación: `_supabase/DESPLIEGUE-Y-RECUPERACION.md`. Reversión: `_supabase/2026-12-11-equipo-contrato-sincronizacion-revertir.sql` (probada). Aclaraciones y propuestas para el escritorio: `_supabase/NOTAS-COORDINACION-ESCRITORIO.md`.

**Requisito:** aplicar antes `coordinacion-agendas.sql` (o una corrección equivalente de `motivo_ocupado` y `publicar_agenda`). El esquema base tiene dos defectos previos: acepta dos altas del móvil en la misma hora y dos publicaciones simultáneas chocan. Están reproducidos en PostgreSQL 17. La migración avisa con `WARNING` si los detecta.

## 6. Pruebas automatizadas

```powershell
# Sin dependencias (también las ejecuta el workflow existente):
node --test equipo/tests/check.cjs
# PostgreSQL local (PGlite, instalado fuera del repositorio):
$env:PGLITE_MODULE = 'C:\ruta\node_modules\@electric-sql\pglite\dist\index.js'
$env:ESQUEMA_SQL = 'C:\ruta\app-del-salon\supabase\esquema.sql'
$env:COORDINACION_SQL = 'C:\ruta\coordinacion-agendas.sql'   # opcional
node --test _supabase/pruebas/contrato-sincronizacion.test.mjs
node --test _supabase/pruebas/propuesta-clientas.test.mjs        # propuesta P2 (mismas variables)
# Concurrencia con varias conexiones a un PostgreSQL 17 real y desechable (embedded-postgres + pg):
$env:EMBEDDED_PG_MODULE = 'C:\ruta\node_modules\embedded-postgres\dist\index.js'
$env:PG_MODULE = 'C:\ruta\node_modules\pg\lib\index.js'
node --test _supabase/pruebas/concurrencia.test.mjs
# Recorrido en navegador simulado (jsdom, fuera del repositorio):
$env:JSDOM_MODULE = 'C:\ruta\node_modules\jsdom'
node --test equipo/tests/navegador.cjs
```

Las pruebas marcadas `todo` documentan defectos conocidos que todavía no están corregidos: la suplantación por email, pendiente de P1, y los defectos del esquema base sin la coordinación. Se ejecutan, pero no cuentan como superadas.

Sin las variables, esas pruebas se **omiten**: no se dan por superadas.
