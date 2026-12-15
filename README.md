# Begoña Granero · Peluquería en Alpedrete

Una persona que quiere reservar varios tratamientos necesita saber cuándo hay tiempo para todos. La agenda de esta web tiene en cuenta los servicios elegidos al consultar los huecos disponibles.

[Ver el caso en Axoryn](https://axoryn.es/casos/peluqueria.html) · [Explorar el código](./index.html)

![Portada de la peluquería con el salón, los precios y el botón para pedir cita](https://raw.githubusercontent.com/Ignacio25-eng/AXORYN-DIGITAL-STUDIO/main/img/capturas/reservas-inicio.jpg)

## Del catálogo al calendario

1. **Elegir servicios.** El catálogo agrupa los tratamientos por categoría y muestra sus precios.
2. **Buscar un hueco.** La agenda permite consultar la primera cita disponible o explorar otras fechas.
3. **Guardar la cita.** Tras la confirmación, la web permite descargar un archivo de calendario en formato iCalendar (`.ics`).

## Cómo está hecha

La interfaz combina **HTML, CSS y JavaScript** en [index.html](./index.html). Para seguir la lógica de la agenda, empieza por `consultarAgenda`, continúa con `pintarHoras` y revisa cómo `citaComoIcs` genera el evento de calendario.

Para explorar la interfaz sin crear una reserva, selecciona un servicio y cambia de fecha en el calendario. Detente antes de confirmar la cita.

---

Desarrollo web por [Ignacio Garrido Martínez](https://github.com/Ignacio25-eng) · [Axoryn Digital Studio](https://axoryn.es/) · [Contacto](mailto:contacto@axoryn.es)
