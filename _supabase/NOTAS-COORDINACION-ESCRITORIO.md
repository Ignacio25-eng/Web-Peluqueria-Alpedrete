# Notas para coordinar con el escritorio · Contrato v2 (sin cambios unilaterales)

Para la sesión que adapta el escritorio. El contrato v2 **no ha cambiado**. Estas son aclaraciones que salen de las pruebas y propuestas que hay que acordar antes de aplicarlas.

## Aclaraciones (el comportamiento actual, probado)
1. **Requisito:** el contrato v2 debe aplicarse después de `coordinacion-agendas.sql`. Sin ella, el `motivo_ocupado` del esquema base no ve las altas del móvil pendientes, y dos trabajadoras pueden dar la misma hora (reproducido en secuencia y con concurrencia en PostgreSQL 17). La migración v2 avisa con `WARNING`, pero no lo corrige para no duplicar vuestra protección.
2. **`\u0000` en el JSON:** el `jsonb` de PostgreSQL no lo admite. Un `resultado` con ese carácter se trata como texto antiguo (`conflicto` o `indeterminada`, nunca `rechazada`). El escritorio debe quitar los caracteres de control de `mensaje`.
3. **`v`:** se acepta `2` o `"2"`. Cualquier otro valor (por ejemplo `3`) se trata como texto antiguo. Si algún día hay una v3, se coordina antes.
4. **`mensaje`:** se recorta a 200 caracteres y los caracteres de control se cambian por espacios. Se guarda como texto y el móvil lo escapa. No pongáis HTML ni datos personales.
5. **Prueba de conservación:** al crear, el servidor busca `agenda.web_id = cambios.id`. Si el escritorio publica solo una ventana de fechas y la cita queda fuera, un texto antiguo saldría `indeterminada`. Con el formato 2 no influye, salvo para corregir un `rechazada` que en realidad está en la agenda.
6. **Reclasificar:** volver a enviar un `id` ya aplicado con otro `resultado` recalcula el estado. Volver a enviar el mismo `resultado` no hace nada.
7. **Reservas del propio escritorio** (`escritorio_reservar`, `autor_nombre = 'Escritorio'`): el contrato v2 no las clasifica de forma distinta y no salen en el historial del móvil. Su conflicto sigue siendo vuestro (⚠ en el escritorio).
8. **Concurrencia probada** con conexiones independientes: la misma solicitud desde 10 conexiones crea una cita; un reintento durante la primera espera y devuelve la original; si la primera se deshace, el reintento crea una; publicar y dar citas a la vez no bloquea; las cancelaciones simultáneas producen una sola.

## Propuestas a acordar (no aplicadas)
| # | Propuesta | Motivo | Impacto en el escritorio |
|---|---|---|---|
| P1 | Vincular `personal` con `auth.users.id` en lugar del email (lo estáis preparando) | Hoy, cambiar el email de Auth da acceso al historial y a los fichajes de otra trabajadora. Hay una prueba `todo` que lo demuestra. | Publicar el `user_id` en `personal`. `mi_trabajadora()` debe usarlo. Cuando esté, la prueba `todo` debe pasar y se quita la marca. |
| P2 | Teléfonos enmascarados y límite de búsquedas (`propuestas/2026-12-11-restricciones-clientas.sql`) | Reducir lo que una cuenta comprometida puede extraer | Ninguno: solo cambia lo que ve el móvil. Redefine `agenda_equipo` sobre la v2; si P1 cambia `agenda_equipo`, hay que fusionar las dos versiones. |
| P3 | Que el escritorio envíe siempre el formato 2, también para `sincronizada` (`{"v":2,"estado":"sincronizada"}`) | Distinguir un escritorio nuevo de uno antiguo al leer los datos | Ninguno en el servidor: `''` sigue valiendo |
| P4 | Si P1 o P2 tocan `agenda_equipo`, `permisos.sql` o `publicar_agenda`, acordad el orden de aplicación y repetid las pruebas (`_supabase/pruebas/*`) | Varias migraciones redefinen las mismas funciones | Coordinar el orden |
