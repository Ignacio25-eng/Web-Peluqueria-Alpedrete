// ══════════════════════════════════════════════════
//  AGENDA DEL EQUIPO (web-app para el móvil de las trabajadoras)
//  Lee la agenda que sube la app del salón a Supabase, permite dar, mover y cancelar citas (la app del
//  salón las recoge en menos de un minuto) y fichar la entrada y la salida. Cada trabajadora entra con
//  su usuario; las reglas de quién puede hacer qué están en el repositorio de la app (supabase/esquema.sql).
//  No se guardan datos de clientas en el móvil: solo la sesión y la vista elegida.
// ══════════════════════════════════════════════════
const SUPABASE_URL = 'https://jazzbriexlsmmotuxzit.supabase.co';
const SUPABASE_KEY = 'sb_publishable_KzFizhKF6XEmbGk3l7zLcw_BZO0Br0K';
// Las trabajadoras entran con un usuario ("lucia"); Supabase necesita un email, así que se usa uno inventado
// con este dominio (el mismo que en la app del salón, EquipoService.DominioUsuarios). Un email completo vale tal cual.
const DOMINIO_USUARIOS = 'equipo.begonagranero.es';
function emailDe(usuario) {
  const u = usuario.trim().toLowerCase();
  if (u.includes('@')) return u;
  return u.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9._-]/g, '') + '@' + DOMINIO_USUARIOS;
}
const LS_SESION = 'equipo_sesion';
const LS_VISTA  = 'equipo_vista';
const LS_TEMA = 'equipo_tema';
function aplicarTema(valor) {
  const tema = ['predeterminado','claro','oscuro'].includes(valor) ? valor : 'predeterminado';
  document.documentElement.dataset.tema = tema;
  document.querySelector('meta[name="color-scheme"]').content = tema === 'oscuro' ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]').content = {predeterminado:'#fff4f8',claro:'#f2f2f2',oscuro:'#111111'}[tema];
  document.querySelectorAll('input[name="tema"]').forEach(b => b.checked = b.value === tema);
  escribir(LS_TEMA, tema);
}
aplicarTema(leer(LS_TEMA));
document.querySelectorAll('input[name="tema"]').forEach(b => b.addEventListener('change', () => aplicarTema(b.value)));

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function leer(clave) { try { return JSON.parse(localStorage.getItem(clave)); } catch { return null; } }
function escribir(clave, valor) { try { valor == null ? localStorage.removeItem(clave) : localStorage.setItem(clave, JSON.stringify(valor)); } catch { } }

// ── Fechas (siempre en la hora del móvil) ──
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const deIso = s => { const [a, m, d] = s.split('-').map(Number); return new Date(a, m - 1, d); };
const masDias = (s, n) => { const d = deIso(s); d.setDate(d.getDate() + n); return iso(d); };
const lunesDe = s => { const d = deIso(s); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return iso(d); };
const hoy = () => iso(new Date());
const hm = t => String(t || '').slice(0, 5).replace(/[^0-9:]/g, '');   // también se inserta en HTML: solo dígitos y «:»
const finDe = horas => { const [h, m] = hm(horas[horas.length - 1]).split(':').map(Number); const t = h * 60 + m + 30; return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };
const enMinutos = t => { const [h, m] = hm(t).split(':').map(Number); return h * 60 + m; };
const fmt = (s, op) => deIso(s).toLocaleDateString('es-ES', op);
const may = s => s.charAt(0).toUpperCase() + s.slice(1);
const horaDe = d => d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
const duracion = min => `${Math.floor(min / 60)}:${String(Math.round(min % 60)).padStart(2, '0')}`;

// prioridad 1 (conflictos y rechazos): un aviso menos importante no lo tapa mientras se ve.
// Devuelve false si no se ha mostrado.
function aviso(texto, ms = 3500, prioridad = 0) {
  const t = $('toast');
  if (!t.hidden && prioridad < (aviso.prioridad || 0)) return false;
  t.textContent = texto; t.hidden = false; aviso.prioridad = prioridad;
  clearTimeout(aviso.temp); aviso.temp = setTimeout(() => { t.hidden = true; aviso.prioridad = 0; }, ms);
  return true;
}

// ══════════════════════════════════════════════════
//  SESIÓN Y LLAMADAS A SUPABASE
// ══════════════════════════════════════════════════
class SinSesion extends Error {}
class OperacionObsoleta extends Error {}
let sesion = leer(LS_SESION);
let refrescando = null, generacionSesion=0, operacionAgenda=false;

// AbortSignal.timeout no existe en Safari de iOS 15: sin él, cada petición fallaba como «sin conexión»
function limiteTiempo(ms){if(typeof AbortSignal.timeout==='function')return AbortSignal.timeout(ms);const c=new AbortController();setTimeout(()=>c.abort(),ms);return c.signal;}
function peticionEquipo(url,opciones={}){return fetch(url,{cache:'no-store',...opciones,signal:limiteTiempo(25000)});}
const esTemporal=e=>e instanceof TypeError||e?.name==='TimeoutError'||e?.name==='AbortError'||[502,503,504].includes(e?.status);
const esperar=ms=>new Promise(r=>setTimeout(r,ms));
async function pedirToken(tipo, cuerpo) {
  const generacion=generacionSesion;
  const r = await peticionEquipo(`${SUPABASE_URL}/auth/v1/token?grant_type=${tipo}`, {
    method: 'POST', headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error_description || j.msg || j.message || 'Error al entrar'), { status: r.status });
  if(generacion!==generacionSesion)throw new OperacionObsoleta();
  sesion = { access_token: j.access_token, refresh_token: j.refresh_token, expira: Date.now() + (j.expires_in || 3600) * 1000 - 120000 };
  escribir(LS_SESION, sesion);
}

async function token() {
  if (!sesion) throw new SinSesion();
  if (Date.now() < sesion.expira) return sesion.access_token;
  // Un solo refresco a la vez: el token de refresco solo vale una vez
  const generacion=generacionSesion;
  if(!refrescando){const p=pedirToken('refresh_token',{refresh_token:sesion.refresh_token});refrescando=p;p.then(()=>{if(refrescando===p)refrescando=null;},()=>{if(refrescando===p)refrescando=null;});}
  try{await refrescando;}catch(e){if(generacion!==generacionSesion)throw new OperacionObsoleta();if([400,401,403].includes(e.status)){olvidarSesion();throw new SinSesion();}throw e;}
  if(generacion!==generacionSesion)throw new OperacionObsoleta();
  if(!sesion)throw new SinSesion();
  return sesion.access_token;
}

// Llamada a una función de Supabase.
//  · Un 401 significa que el servidor rechazó el token ANTES de ejecutar nada: se renueva la sesión una
//    vez y se repite (también es seguro en escrituras). Si vuelve a fallar, se cierra la sesión.
//  · lectura: true → un único reintento ante cortes o errores temporales (502/503/504). Las escrituras
//    NUNCA se repiten solas: podrían duplicar la operación.
async function rpc(funcion, args = {}, { lectura = false } = {}) {
  const generacion=generacionSesion;
  for (let intento = 0; ; intento++) {
    try {
      const credencial=await token();
      if(generacion!==generacionSesion)throw new OperacionObsoleta();
      const r = await peticionEquipo(`${SUPABASE_URL}/rest/v1/rpc/${funcion}`, {
        method: 'POST',
        headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${credencial}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
      });
      const texto = await r.text();
      if(generacion!==generacionSesion)throw new OperacionObsoleta();
      if (!r.ok) {
        let j = {}; try { j = JSON.parse(texto); } catch { }
        if (r.status === 401) {
          if (intento === 0 && sesion?.refresh_token) { sesion = { ...sesion, expira: 0 }; continue; }
          olvidarSesion(); throw new SinSesion();
        }
        throw Object.assign(new Error(j.message || 'Error del servidor'), { code: j.code, status: r.status });
      }
      return texto ? JSON.parse(texto) : null;
    } catch (e) {
      if (!lectura || intento > 0 || !esTemporal(e) || generacion!==generacionSesion) throw e;
      await esperar(1200);
      if(generacion!==generacionSesion)throw new OperacionObsoleta();
    }
  }
}

function olvidarSesion() { generacionSesion++; refrescando=null; sesion = null; escribir(LS_SESION, null); }

async function salir(mensaje) {
  const t = sesion?.access_token;
  olvidarSesion();
  datos = null; semanaCargada = ''; servicios = null; yo = null;
  // Nada de la cuenta anterior queda accesible para la siguiente (memoria, pantalla y avisos guardados)
  operaciones = null; operacionesHora = 0; operacionIncierta = null; resumenAvisos = null; recordatoriosVistos = new Set();
  fichajes = []; mesFichajesCargado = null; jornadaInicio = null;
  $('contenido').innerHTML = ''; $('resultadosEquipo').textContent = '';
  $('estadoSync').textContent = 'Sin actualización en esta sesión.';
  escribir(LS_ACTIVIDAD, null); escribir(LS_AVISOS_SYNC, null);
  cerrarHoja();
  mostrarLogin(mensaje);
  if (t) fetch(`${SUPABASE_URL}/auth/v1/logout?scope=local`, { method: 'POST', headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${t}` } }).catch(() => { });
}

// Mensajes para la trabajadora: nunca el texto técnico del servidor
function textoError(err) {
  if (err instanceof SinSesion) return 'La sesión ha caducado. Vuelve a entrar.';
  if (err?.code === 'PGRST202') return 'Esta función todavía no está disponible en el servidor. Avisa a Begoña.';
  if (err instanceof TypeError || err?.name==='TimeoutError' || err?.name==='AbortError') return 'No se pudo conectar con el servidor. Comprueba la conexión e inténtalo de nuevo.';
  if (err?.status === 429) return 'Demasiados intentos seguidos. Espera unos minutos e inténtalo de nuevo.';
  if (err?.status === 403) return 'Tu usuario no tiene permiso para hacer esto. Consúltalo con Begoña.';
  if (err?.status >= 500) return 'El servidor no responde en este momento. Inténtalo de nuevo en unos minutos.';
  return 'No se ha podido completar. Inténtalo de nuevo.';
}

// ══════════════════════════════════════════════════
//  ESTADO
// ══════════════════════════════════════════════════
let yo = null;                 // { trabajadora_id, nombre, salon }
let datos = null;              // lo que devuelve agenda_equipo para la semana cargada
let semanaCargada = '';        // lunes de la semana de «datos»
let servicios = null;          // todos los servicios (se piden la primera vez que hacen falta)
const pref = leer(LS_VISTA) || {};
const vista = { tab: 'agenda', modo: pref.modo === 'semana' ? 'semana' : 'dia', fecha: hoy(), filtro: pref.filtro ?? null };

function guardarVista() { escribir(LS_VISTA, { modo: vista.modo, filtro: vista.filtro }); }

// ── Entrada ──
function mostrarLogin(mensaje) {
  $('resultadosEquipo').textContent='';
  $('estadoFichajeTab').hidden = true;
  $('estadoFichajeTab').textContent = '';
  jornadaInicio=null;
  resumenAvisos=null; recordatoriosVistos.clear(); agendaError=false; datosDescargados=0;
  operaciones=null; operacionesHora=0; operacionIncierta=null; ultimoEstadoFichaje=0;
  datos=null; semanaCargada=''; servicios=null; yo=null; cerrarHoja();
  $('contenido').textContent=''; $('vistaFichar').textContent=''; $('proximasInicio').textContent=''; $('nombrePerfil').textContent=''; $('avatarPerfil').textContent='';
  fichajes=[]; versionCargaAgenda++; versionCargaFichajes++;
  $('buscarCita').value=''; $('hola').textContent=''; $('chips').textContent=''; $('pie').textContent=''; $('tiempoInicio').textContent=''; $('totalInicio').textContent='—'; $('pendientesInicio').textContent='—'; $('estadoSync').textContent='Sin actualización en esta sesión.'; $('toast').hidden=true; $('toast').textContent=''; $('contenido').classList.remove('cargando');
  mesFichajes=hoy().slice(0,7); mesFichajesCargado=null;
  $('pantallaApp').hidden = true;
  $('pantallaLogin').hidden = false;
  $('errorLogin').hidden = !mensaje;
  $('errorLogin').textContent = mensaje || '';
}

const mensajeInicio = err => err.sinAcceso ? err.message : err instanceof SinSesion ? '' : textoError(err);

$('formLogin').addEventListener('submit', async e => {
  e.preventDefault();
  const usuario = $('email').value.trim(), contrasena = $('contrasena').value;
  if (!usuario || !contrasena) { mostrarLogin('Escribe tu usuario y tu contraseña.'); return; }
  const email = emailDe(usuario);
  $('btnEntrar').disabled = true; $('btnEntrar').textContent = 'Entrando…';
  try {
    try { await pedirToken('password', { email, password: contrasena }); }
    catch (err) { mostrarLogin(err.status === 400 ? 'El usuario o la contraseña no son correctos.' : err instanceof OperacionObsoleta ? '' : textoError(err)); return; }
    $('contrasena').value = '';
    try { await empezar(); }
    catch (err) { olvidarSesion(); mostrarLogin(mensajeInicio(err)); }
  } finally {
    $('btnEntrar').disabled = false; $('btnEntrar').textContent = 'Entrar';
  }
});

// Comprueba quién ha entrado y abre la agenda
async function empezar() {
  const r = await rpc('equipo_yo');
  if (!r?.ok) {
    olvidarSesion();
    throw Object.assign(new Error('Este usuario no tiene acceso a la agenda. Pide a Begoña que lo ponga en tu ficha de la app del salón.'), { sinAcceso: true });
  }
  yo = r;
  actividadGuardada=0; marcarActividad();
  if (vista.filtro !== 'todas') vista.filtro = yo.trabajadora_id ?? 'todas';
  $('hola').textContent = yo.trabajadora_id ? `Hola, ${yo.nombre}` : 'Agenda del salón';
  $('pantallaLogin').hidden = true;
  $('pantallaApp').hidden = false;
  $('nombrePerfil').textContent = yo.nombre || 'Equipo del salón';
  $('avatarPerfil').textContent = $('nombrePerfil').textContent.charAt(0).toUpperCase();
  cambiarTab('inicio');
}

function cambiarTab(tab) {
  vista.tab = tab;
  document.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tab === tab)));
  $('controlesAgenda').hidden = tab !== 'agenda';
  $('pie').hidden = tab !== 'agenda';
  $('vistaAgenda').hidden = tab !== 'agenda';
  $('btnNueva').hidden = tab !== 'agenda';
  $('vistaFichar').hidden = tab !== 'fichar';
  $('vistaInicio').hidden = tab !== 'inicio';
  $('vistaPerfil').hidden = tab !== 'perfil';
  if(tab==='perfil'){ $('prefAgenda').value=vista.modo; $('prefFiltro').value=vista.filtro==='todas'?'todas':'propia'; $('prefFiltro').disabled=!yo?.trabajadora_id; }
  if (tab === 'inicio') {
    vista.fecha=hoy(); pintarResumenInicio(); cargar(true);
    $('fechaInicio').textContent = new Date().toLocaleDateString('es-ES',{weekday:'long',day:'numeric',month:'long'});
    cargarEstadoFichaje();
  }
  window.scrollTo(0, 0);
  if (tab === 'agenda') cargar();
  if (tab === 'fichar') cargarFichajes();
}

// ── Carga de la semana que se está viendo ──
let versionCargaAgenda=0, agendaError=false, agendaErrorTexto='', datosDescargados=0, resumenAvisos=null, recordatoriosVistos=new Set();
async function cargar(forzar = false) {
  const lunes = lunesDe(vista.fecha);
  const version=++versionCargaAgenda, usuario=yo;
  if (!usuario||!sesion)return;
  if (!forzar && lunes === semanaCargada && datos&&!agendaError) { $('contenido').classList.remove('cargando'); pintar(); return; }
  $('contenido').classList.add('cargando');
  try {
    const d = await rpc('agenda_equipo', { p_desde: lunes, p_hasta: masDias(lunes, 6) }, { lectura: true });
    if (version!==versionCargaAgenda||yo!==usuario||!sesion||lunesDe(vista.fecha) !== lunes) return;   // mientras tanto se ha cambiado de semana
    detectarCambiosAgenda(d,lunes);
    datos = d; semanaCargada = lunes; agendaError=false; agendaErrorTexto=''; datosDescargados=Date.now();
    recibirResultados(d.resultados);
    pintarEstadoSync();
    pintar();
  } catch (err) {
    if(version!==versionCargaAgenda||yo!==usuario)return;
    if (err instanceof OperacionObsoleta) return;
    if (err instanceof SinSesion) { mostrarLogin(textoError(err)); return; }
    if (!datos || semanaCargada !== lunes) { datos = null; }
    agendaError=true; agendaErrorTexto=textoError(err);
    pintarEstadoSync();
    pintarResultadosEquipo(operaciones);
    pintar();
  } finally {
    if(version===versionCargaAgenda)$('contenido').classList.remove('cargando');
  }
}

// ══════════════════════════════════════════════════
//  QUIÉN TRABAJA Y CUÁNDO
// ══════════════════════════════════════════════════
const persona = id => datos?.personal.find(p => p.id === id);
// Solo colores #rrggbb: el valor va dentro de un atributo style
const colorSeguro = c => /^#[0-9a-f]{3,8}$/i.test(String(c ?? '')) ? c : '#B8827F';
const colorDe = id => colorSeguro(persona(id)?.color);

function horarioDe(fecha) {
  if (!datos) return null;
  if (datos.dias_cerrados.includes(fecha)) return { cerrado: true, motivo: 'El salón cierra este día' };
  const h = datos.horario.find(x => x.dia === deIso(fecha).getDay());
  if (!h || !h.abierto) return { cerrado: true, motivo: 'El salón no abre este día' };
  return h;
}

function textoHorario(h) {
  return h.tiene_descanso
    ? `de ${hm(h.apertura)} a ${hm(h.descanso_desde)} y de ${hm(h.descanso_hasta)} a ${hm(h.cierre)}`
    : `de ${hm(h.apertura)} a ${hm(h.cierre)}`;
}

// Cómo tiene el día una trabajadora: { tipo: 'trabaja' | 'libre' | 'ausente' | 'cerrado', texto }
function diaDe(id, fecha) {
  const h = horarioDe(fecha);
  if (!h) return null;
  if (h.cerrado) return { tipo: 'cerrado', texto: h.motivo };
  const p = persona(id);
  if (p?.dias_libres.includes(deIso(fecha).getDay())) return { tipo: 'libre', texto: 'Día libre' };
  const aus = datos.ausencias.filter(a => a.trabajadora_id === id && a.desde <= fecha && a.hasta >= fecha);
  if (aus.some(a => a.todo_el_dia)) return { tipo: 'ausente', texto: 'Ausencia todo el día' };
  const horas = aus.map(a => `no está de ${hm(a.hora_desde)} a ${hm(a.hora_hasta)}`);
  return { tipo: 'trabaja', texto: `Trabaja ${textoHorario(h)}` + (horas.length ? ` · ${horas.join(', ')}` : '') };
}

// ══════════════════════════════════════════════════
//  PINTAR LA AGENDA
// ══════════════════════════════════════════════════
const ESTADOS = {
  pendiente:     ['Pendiente', 'etq-pend'],
  confirmada:    ['Confirmada', 'etq-conf'],
  realizada:     ['Realizada', 'etq-hecha'],
  cancelada:     ['Cancelada', 'etq-anul'],
  no_presentada: ['No vino', 'etq-anul'],
};
// Icono de teléfono dibujado (el emoji ☎ sale grande y rojo en iPhone)
const telefonoLlamable = t => String(t ?? '').replace(/\D/g, '').length >= 9;
const ICONO_TEL = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" style="vertical-align:-2px;margin-right:5px"><path fill="currentColor" d="M6.6 10.8a15.5 15.5 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1z"/></svg>';
const anulada = c => c.estado === 'cancelada' || c.estado === 'no_presentada';
const editable = c => c.cita_id != null && (c.estado === 'pendiente' || c.estado === 'confirmada') && c.fecha >= hoy();

function normalizarConsulta(v){return String(v??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();}
function citasDe(fecha) {
  const q=normalizarConsulta($('buscarCita').value);
  return (datos?.citas || [])
    .filter(c => c.fecha === fecha && (vista.filtro === 'todas' || c.trabajadora_id === vista.filtro) && (!q||normalizarConsulta([c.cliente_nombre,c.cliente_apellido,c.cliente_telefono,c.servicios].join(' ')).includes(q)))
    .sort((a, b) => enMinutos(a.horas[0]) - enMinutos(b.horas[0]) || (persona(a.trabajadora_id)?.nombre || '').localeCompare(persona(b.trabajadora_id)?.nombre || ''));
}

let jornadaInicio=null;
function pintarRelojInicio(){
  $('horaInicio').textContent=horaDe(new Date());
  const j=jornadaInicio;
  if(!yo?.trabajadora_id){$('tiempoInicio').textContent='';return;}
  if(!j||j.dia!==hoy()){$('tiempoInicio').textContent='Tiempo trabajado: sin confirmar';return;}
  const extra=j.entrada?Math.max(0,(Date.now()-j.entrada)/60000):0;
  $('tiempoInicio').textContent='Tiempo trabajado hoy: '+duracion(Math.floor(j.total+extra))+' h (estimado)';
}
function pintarResumenInicio(){
  pintarRelojInicio();
  $('tituloResumen').textContent=yo?.trabajadora_id?'Mis citas de hoy':'Citas del salón hoy';
  const disponible=datos&&semanaCargada===lunesDe(hoy());
  const aviso=$('avisoResumen');
  if(!disponible){aviso.textContent='Agenda de hoy no disponible.';$('totalInicio').textContent='—';$('pendientesInicio').textContent='—';$('proximasInicio').textContent='No hay datos actualizados.';return;}
  const citas=(datos.citas||[]).filter(c=>c.fecha===hoy()&&!anulada(c)&&(!yo?.trabajadora_id||c.trabajadora_id===yo.trabajadora_id)&&c.horas?.length).sort((a,b)=>enMinutos(a.horas[0])-enMinutos(b.horas[0]));
  const proximas=citas.filter(c=>enMinutos(c.horas[0])>=enMinutos(horaDe(new Date())));
  aviso.textContent=(agendaError||!navigator.onLine||agendaDesactualizada())?'Agenda posiblemente desactualizada. Comprueba los cambios con el salón.':'Resumen de la agenda sincronizada.';
  $('totalInicio').textContent=citas.length;
  $('pendientesInicio').textContent=proximas.length;
  $('proximasInicio').innerHTML=proximas.slice(0,3).map(c=>'<div class="proxima-inicio"><time>'+esc(hm(c.horas[0]))+'</time><div><strong>'+esc([c.cliente_nombre,c.cliente_apellido].filter(Boolean).join(' ')||'Sin nombre')+'</strong><small>'+esc(c.servicios||'Servicio sin especificar')+'</small></div></div>').join('')||'<p>No hay más citas previstas para hoy.</p>';
}
function pintar() {
  pintarResumenInicio();
  $('buscarCitaEstado').textContent=$('buscarCita').value.trim()?'Filtro activo: solo citas coincidentes del día o semana seleccionados.':'';
  document.querySelectorAll('[data-vista]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.vista === vista.modo)));
  if (vista.modo === 'dia') {
    const rel = vista.fecha === hoy() ? 'Hoy' : vista.fecha === masDias(hoy(), 1) ? 'Mañana' : vista.fecha === masDias(hoy(), -1) ? 'Ayer' : '';
    $('tituloFecha').innerHTML = `${esc(may(fmt(vista.fecha, { weekday: 'long', day: 'numeric', month: 'long' })))}${rel ? `<small>${rel}</small>` : ''}`;
  } else {
    const l = lunesDe(vista.fecha), d = masDias(l, 6);
    $('tituloFecha').innerHTML = `${esc(fmt(l, { day: 'numeric', month: 'short' }))} – ${esc(fmt(d, { day: 'numeric', month: 'short' }))}<small>Semana</small>`;
  }
  $('btnHoy').hidden = vista.modo === 'dia' ? vista.fecha === hoy() : lunesDe(vista.fecha) === lunesDe(hoy());

  const personal = datos?.personal || [];
  if (vista.filtro !== 'todas' && datos && !persona(vista.filtro)) vista.filtro = 'todas';
  $('chips').innerHTML = [`<button class="chip" type="button" data-filtro="todas" aria-pressed="${vista.filtro === 'todas'}">Todas</button>`]
    .concat(personal.map(p => `<button class="chip" type="button" data-filtro="${Number(p.id)}" aria-pressed="${vista.filtro === p.id}">` +
      `<span class="punto" style="background:${esc(colorSeguro(p.color))}"></span>${p.id === yo?.trabajadora_id ? 'Mi agenda' : esc(p.nombre)}</button>`)).join('');

  if (!datos) { $('contenido').innerHTML = '<p class="vacio">No se ha podido cargar la agenda.</p>'; pintarPie(); return; }
  $('contenido').innerHTML = vista.modo === 'dia' ? pintarDia(vista.fecha) : pintarSemana();
  pintarPie();
}

function tarjetaDia(fecha) {
  const h = horarioDe(fecha);
  if (vista.filtro !== 'todas') {
    const d = diaDe(vista.filtro, fecha);
    const clase = d.tipo === 'cerrado' ? 'cerrado' : d.tipo === 'trabaja' ? '' : 'libre';
    return `<div class="estado-dia ${clase}"><strong>${esc(persona(vista.filtro)?.nombre || '')}</strong><span class="linea">${esc(d.texto)}</span></div>`;
  }
  if (h.cerrado) return `<div class="estado-dia cerrado"><strong>Salón cerrado</strong><span class="linea">${esc(h.motivo)}</span></div>`;
  const fuera = (datos.personal || []).map(p => ({ p, d: diaDe(p.id, fecha) })).filter(x => x.d.tipo !== 'trabaja' || x.d.texto.includes('no está'));
  return `<div class="estado-dia"><strong>Abierto ${esc(textoHorario(h))}</strong>` +
    (fuera.length ? `<span class="linea">${fuera.map(x => `${esc(x.p.nombre)}: ${esc(x.d.tipo === 'trabaja' ? x.d.texto.split(' · ')[1] : x.d.texto.toLowerCase())}`).join(' · ')}</span>` : '') +
    `</div>`;
}

function agendaDesactualizada() {
  const publicada = Date.parse(datos?.publicada);
  return !Number.isFinite(publicada) || Date.now() - publicada > 15 * 60000;
}

function proximaCitaPropia(fecha, citas) {
  if (fecha !== hoy() || !yo?.trabajadora_id || vista.filtro !== yo.trabajadora_id || agendaError || !navigator.onLine || agendaDesactualizada()) return null;
  const ahora = enMinutos(horaDe(new Date()));
  return citas.find(cita => !anulada(cita) && enMinutos(cita.horas?.[0]) >= ahora) || null;
}

function tarjetaProxima(cita) {
  const nombre = [cita.cliente_nombre, cita.cliente_apellido].filter(Boolean).join(' ') || 'Sin nombre';
  return `<button class="proxima-cita" type="button" data-proxima="${esc(cita.id)}" aria-haspopup="dialog">
    <span>Tu próxima cita</span>
    <strong>${esc(hm(cita.horas[0]))} · ${esc(nombre)}</strong>
    ${cita.servicios ? `<small>${esc(cita.servicios)}</small>` : ''}
    <b aria-hidden="true">›</b>
  </button>`;
}

function pintarDia(fecha) {
  const citas = citasDe(fecha);
  const proxima = proximaCitaPropia(fecha, citas);
  const mensaje = agendaDesactualizada() && !horarioDe(fecha)?.cerrado
    ? 'No hay citas sincronizadas para este día.'
    : 'No hay citas.';
  return tarjetaDia(fecha) + (proxima ? tarjetaProxima(proxima) : '') +
    (citas.length ? citas.map(tarjetaCita).join('') : `<p class="vacio">${mensaje}</p>`);
}

function textoPendiente(c) {
  if (!c.pendiente) return '';
  if (c.origen === 'web' && c.cita_id == null) return 'Reservada en la web: el ordenador del salón aún no la ha pasado a su agenda.';
  if (c.cita_id == null) return `Dada desde el móvil por ${c.cambiada_por}: el ordenador del salón aún no la ha recogido.`;
  // La clienta respondió al recordatorio desde su enlace (confirmar.html)
  if ((c.cambiada_por || '').startsWith('La clienta'))
    return `${anulada(c) ? '✕ Cancelada' : '✓ Confirmada'} por la clienta desde el recordatorio de WhatsApp.`;
  return `${anulada(c) ? 'Cancelada' : 'Cambiada'} desde el móvil por ${c.cambiada_por}: el ordenador del salón aún no lo ha recogido.`;
}

function tarjetaCita(c) {
  const [txt, cls] = ESTADOS[c.estado] || ESTADOS.pendiente;
  const p = persona(c.trabajadora_id);
  const tel = String(c.cliente_telefono || '').replace(/[^0-9+]/g, '');
  const nombre = `${c.cliente_nombre} ${c.cliente_apellido}`.trim() || 'Sin nombre';
  const tocable = editable(c);
  // Un teléfono enmascarado por el servidor («••• ••• 123») se muestra, pero sin enlace para llamar
  const pend = textoPendiente(c);
  return `<article class="cita${anulada(c) ? ' anulada' : ''}${tocable ? ' tocable' : ''}" ${tocable ? `data-cita="${esc(c.id)}" role="button" tabindex="0"` : ''}>
    <div class="barra" style="background:${esc(colorDe(c.trabajadora_id))}"></div>
    <div class="cuerpo">
      <div class="arriba">
        <span class="hora">${hm(c.horas[0])} – ${finDe(c.horas)}</span>
        <span class="etiqueta ${cls}">${txt}</span>
        ${c.origen === 'web' ? '<span class="etiqueta etq-web">Web</span>' : ''}
        ${tocable ? '<span class="mas" aria-hidden="true">⋯</span>' : ''}
      </div>
      <div class="nombre">${esc(nombre)}</div>
      ${c.servicios ? `<div class="servicios">${esc(c.servicios)}</div>` : ''}
      <div class="abajo">
        ${vista.filtro === 'todas' ? `<span class="quien"><span class="punto" style="background:${esc(colorDe(c.trabajadora_id))}"></span>${esc(p?.nombre || '¿?')}</span>` : ''}
        ${telefonoLlamable(tel) ? `<a class="tel" href="tel:${esc(tel)}">${ICONO_TEL}${esc(c.cliente_telefono)}</a>`
          : c.cliente_telefono ? `<span class="tel">${ICONO_TEL}${esc(c.cliente_telefono)}</span>` : ''}
      </div>
      ${pend ? `<div class="aviso">${esc(pend)}</div>` : ''}
    </div>
  </article>`;
}

function pintarSemana() {
  const lunes = lunesDe(vista.fecha);
  let html = '';
  for (let i = 0; i < 7; i++) {
    const f = masDias(lunes, i);
    const citas = citasDe(f);
    const activas = citas.filter(c => !anulada(c)).length;
    const h = horarioDe(f);
    const sub = vista.filtro !== 'todas' ? diaDe(vista.filtro, f).texto : h.cerrado ? 'Cerrado' : '';
    html += `<section class="dia${f === hoy() ? ' es-hoy' : ''}">
      <button class="dia-cab" type="button" data-dia="${f}">
        <span class="nom">${esc(may(fmt(f, { weekday: 'long', day: 'numeric' })))}${sub ? `<small>${esc(sub)}</small>` : ''}</span>
        <span class="cuenta">${activas ? `${activas} cita${activas === 1 ? '' : 's'}` : ''}</span>
        <span class="ir" aria-hidden="true">›</span>
      </button>
      ${citas.map(c => `<div class="fila-cita${anulada(c) ? ' anulada' : ''}">
          <span class="h">${hm(c.horas[0])}</span>
          <span class="t">${esc(`${c.cliente_nombre} ${c.cliente_apellido}`.trim() || 'Sin nombre')}${c.servicios ? ` <span>· ${esc(c.servicios)}</span>` : ''}${vista.filtro === 'todas' ? ` <span>· ${esc(persona(c.trabajadora_id)?.nombre || '')}</span>` : ''}</span>
          <span class="punto" style="background:${esc(colorDe(c.trabajadora_id))}"></span>
        </div>`).join('')}
    </section>`;
  }
  return html;
}

// Perfil › Sincronización: tres datos distintos que no deben confundirse. La descarga es cuándo este móvil pidió la
// agenda; la publicación, cuándo la envió el ordenador del salón; el estado dice si se puede considerar al día.
function lineasEstadoSync({ descargada, publicada, error, enLinea, ahora = Date.now() }) {
  const fecha = v => new Date(v).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const pub = publicada ? new Date(publicada) : null, pubValida = pub && Number.isFinite(pub.getTime());
  const estado = !enLinea ? 'Sin conexión: se muestra la última agenda descargada.'
    : error ? 'No se pudo actualizar: la agenda puede no estar al día.'
    : !descargada ? 'Sin descargar en esta sesión.'
    : !pubValida ? 'El ordenador del salón todavía no ha enviado la agenda.'
    : ahora - pub.getTime() > 15 * 60000 ? 'Posiblemente desactualizada: el ordenador del salón lleva más de 15 minutos sin publicar.'
    : 'Al día.';
  return ['Última descarga en este móvil: ' + (descargada ? fecha(descargada) : 'ninguna en esta sesión') + '.',
          'Última publicación del ordenador del salón: ' + (pubValida ? fecha(pub) : 'sin datos') + '.',
          'Estado de la agenda: ' + estado];
}
function pintarEstadoSync() {
  $('estadoSync').innerHTML = lineasEstadoSync({ descargada: datosDescargados, publicada: datos?.publicada, error: agendaError, enLinea: navigator.onLine }).map(esc).join('<br>');
}

// Cuándo envió datos el ordenador del salón por última vez (lo hace cada minuto si está encendido)
function pintarPie() {
  pintarEstadoSync();
  // Sin conexión o tras un fallo: nunca se presenta como «al día» la agenda descargada antes
  if (agendaError || !navigator.onLine) {
    const motivo = !navigator.onLine ? 'Sin conexión a Internet.' : (agendaErrorTexto || 'No se ha podido actualizar la agenda.');
    $('pie').innerHTML = `<span class="aviso">${esc(motivo)} ${datos && datosDescargados
      ? `Se muestra la agenda descargada a las ${esc(horaDe(new Date(datosDescargados)))}: puede no estar al día.`
      : 'No hay agenda descargada para estas fechas.'}</span>`;
    return;
  }
  const f = datos?.publicada ? new Date(datos.publicada) : null;
  if (!f || !Number.isFinite(f.getTime())) { $('pie').textContent = 'El ordenador del salón todavía no ha enviado la agenda.'; return; }
  const cuando = f.toDateString() === new Date().toDateString()
    ? `hoy a las ${horaDe(f)}`
    : f.toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  $('pie').innerHTML = agendaDesactualizada()
    ? `<span class="aviso">El ordenador del salón no envía cambios desde ${esc(cuando)}: puede que falten las citas más recientes, y lo que hagáis desde el móvil no llegará a su agenda hasta que se encienda.</span>`
    : `Agenda al día · Último envío del salón: ${esc(cuando)}.`;
}

// ══════════════════════════════════════════════════
//  HOJA PARA FORMULARIOS
// ══════════════════════════════════════════════════
let hojaAbierta = null;   // función que se llama al cerrar (o null)

function abrirHoja(titulo, html) {
  $('hojaTitulo').textContent = titulo;
  $('hojaCuerpo').innerHTML = html;
  $('hoja').hidden = false;
  $('hoja').scrollTop = 0;
  document.body.style.overflow = 'hidden';
  hojaAbierta = true;
}

function cerrarHoja() {
  $('hoja').hidden = true;
  $('hojaCuerpo').innerHTML = '';
  document.body.style.overflow = '';
  hojaAbierta = null;
}

$('btnCerrarHoja').addEventListener('click',()=>{
  if(operacionAgenda){aviso('Espera a que termine la operación.');return;}
  const incierta=!!operacionIncierta;
  cerrarHoja();
  if(incierta){aviso('La operación quedó sin confirmar. Comprueba la agenda antes de repetirla.',6000);cargar(true);}
});

const opcionesPersonal = elegida => (datos?.personal || [])
  .map(p => `<option value="${Number(p.id)}"${p.id === elegida ? ' selected' : ''}>${esc(p.nombre)}${p.id === yo?.trabajadora_id ? ' (tú)' : ''}</option>`).join('');

// Horas libres para una trabajadora, un día y una duración; pinta los botones en el contenedor
async function pintarHoras(cont, { trabajadora, fecha, duracion: min, ignorar = null }, alElegir) {
  if (!trabajadora || !fecha || !min) { cont.innerHTML = '<p class="ayuda">Elige trabajadora, servicios y día para ver las horas libres.</p>'; alElegir(null); return; }
  cont.innerHTML = '<p class="ayuda">Buscando horas libres…</p>';
  alElegir(null);
  const pedido = (pintarHoras.ultimo = {});
  try {
    const r = await rpc('equipo_horas_libres', { p_trabajadora: trabajadora, p_fecha: fecha, p_duracion: min, p_ignorar_cita: ignorar });
    if (pedido !== pintarHoras.ultimo || !cont.isConnected) return;   // ya se ha pedido otra cosa
    if (!r.horas.length) { cont.innerHTML = `<p class="ayuda">${esc(r.motivo || 'No hay horas libres.')}</p>`; return; }
    cont.innerHTML = `<div class="horas">${r.horas.map(h => `<button type="button" data-hora="${esc(h)}" aria-pressed="false">${esc(h)}</button>`).join('')}</div>`;
    cont.querySelectorAll('[data-hora]').forEach(b => b.addEventListener('click', () => {
      cont.querySelectorAll('[data-hora]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
      alElegir(b.dataset.hora);
    }));
  } catch (err) {
    if (pedido === pintarHoras.ultimo) cont.innerHTML = `<p class="error">${esc(textoError(err))}</p>`;
  }
}

// Misma regla que el escritorio (ServiciosPredeterminados.EsBono): sección «Bono(s)», nombre que empieza por
// Bono(s)/Ciclo(s) o que indica varias sesiones («6 sesiones»). Se venden y canjean en el salón, no se reservan aquí.
function esBonoServicio(s) {
  const nombre = String(s?.nombre ?? "").trim(), seccion = String(s?.seccion ?? "").trim();
  return /^bonos?$/i.test(seccion) || /^(?:bonos?|ciclos?)(?![a-z0-9áéíóúüñ])/i.test(nombre) || /(?<![a-z0-9áéíóúüñ])(?:[2-9]|[1-9]\d+)\s*sesiones(?![a-z0-9áéíóúüñ])/i.test(nombre);
}
async function cargarServicios() {
  if(servicios)return servicios;
  const gen=generacionSesion, lista=await rpc('equipo_servicios',{},{lectura:true});
  if(gen!==generacionSesion)throw new OperacionObsoleta();
  servicios=lista.filter(s => !esBonoServicio(s));return servicios;
}

// ══════════════════════════════════════════════════
//  OPERACIONES DE AGENDA SIN DUPLICADOS
//  · Una operación a la vez (operacionAgenda) y el botón desactivado mientras se envía.
//  · Con el contrato 2 del servidor cada envío lleva una «solicitud» (UUID). Si se pierde la respuesta,
//    repetirla con la MISMA solicitud no duplica nada: el servidor devuelve el resultado original.
//  · Sin respuesta: se consulta el historial para saber si se registró. Si no consta, se ofrece
//    reintentar con la misma solicitud y los mismos datos (el formulario queda bloqueado). Nunca se
//    reintenta solo.
//  · Servidor sin contrato 2: el botón queda bloqueado y se pide comprobar la agenda (como antes).
// ══════════════════════════════════════════════════
function nuevaSolicitud() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
const contratoServidor = () => Number(datos?.contrato) || 1;
// Identidad de la cita que se ve en pantalla (agenda_equipo.cita_uid). Si el servidor la admite (protege_cita), mover y
// cancelar la envían: tras una restauración que renumere citas, el número viejo nunca toca otra cita.
// W4: el número de la trabajadora (yo.trabajadora_id) solo sirve para pintar; no se guarda como identidad.
function conIdentidadCita(args, c) {
  if (contratoServidor() >= 2 && datos?.protege_cita === true) args.p_cita_uid = c?.cita_uid ?? null;
  return args;
}
let operacionIncierta = null;   // { solicitud } de la última operación que se quedó sin respuesta

function bloquearFormulario(boton, bloquear) {
  boton.closest('.hoja-cuerpo')?.querySelectorAll('input, select, textarea, button').forEach(el => { if (el !== boton) el.disabled = bloquear; });
}

// ¿Consta la solicitud en el servidor? true / false / null (no se ha podido saber)
async function comprobarSolicitud(solicitud) {
  try {
    const lista = await rpc('equipo_operaciones', { p_dias: 2 }, { lectura: true });
    return Array.isArray(lista) ? lista.some(o => o.solicitud === solicitud) : null;
  } catch { return null; }
}

// envio: estado del formulario { funcion, pendiente }. construir(): argumentos, o null si faltan datos.
async function enviarOperacion(envio, construir, { boton, error, textoBoton, alExito, alRechazo = () => {} }) {
  if (operacionAgenda || !sesion || !boton.isConnected) return;
  error('');
  let peticion = envio.pendiente;
  if (!peticion) {
    const args = construir(); if (!args) return;
    peticion = { funcion: envio.funcion, args: { ...args } };
    if (contratoServidor() >= 2) peticion.args.p_solicitud = nuevaSolicitud();
  }
  const generacion = generacionSesion, solicitud = peticion.args.p_solicitud;
  let final = 'normal';
  operacionAgenda = true; boton.disabled = true; boton.textContent = 'Guardando…';
  try {
    const r = await rpc(peticion.funcion, peticion.args);
    if (generacion !== generacionSesion || !boton.isConnected) return;
    envio.pendiente = null; bloquearFormulario(boton, false);
    if (solicitud && operacionIncierta?.solicitud === solicitud) operacionIncierta = null;
    if (r?.codigo === 'cita_cambiada') {
      // La agenda del salón ha cambiado (copia restaurada, citas renumeradas): nada se ha tocado. No se reintenta con
      // datos viejos: se bloquea el formulario y se recarga la agenda.
      error(r.error || 'La agenda del salón ha cambiado. Cierra esta ventana y vuelve a intentarlo con la agenda actualizada.');
      final = 'bloqueado'; await cargar(true); return;
    }
    if (!r?.ok) { error(r?.error || 'No se ha podido completar.'); alRechazo(); return; }
    await alExito(r, peticion.args);
  } catch (err) {
    if (generacion !== generacionSesion || !boton.isConnected || err instanceof OperacionObsoleta) return;
    // Sesión caducada o error 4xx: el servidor no ha ejecutado esta petición
    if (err instanceof SinSesion) { mostrarLogin(textoError(err)); return; }
    if (err?.status >= 400 && err.status < 500) { error(textoError(err)); final = envio.pendiente ? 'reintentar' : 'normal'; return; }
    // Sin respuesta (corte, tiempo agotado, 5xx): puede que el servidor la haya guardado
    if (solicitud) {
      envio.pendiente = peticion; operacionIncierta = { solicitud };
      bloquearFormulario(boton, true);
      boton.textContent = 'Comprobando…';
      const consta = await comprobarSolicitud(solicitud);
      if (generacion !== generacionSesion || !boton.isConnected) return;
      if (consta) {
        envio.pendiente = null; operacionIncierta = null; bloquearFormulario(boton, false);
        await alExito({ ok: true, comprobada: true }, peticion.args); return;
      }
      final = 'reintentar';
      error(consta === false
        ? 'No consta que se haya guardado. Puedes pulsar Reintentar: no se duplicará.'
        : 'No se ha podido confirmar si se ha guardado. Cuando vuelva la conexión, pulsa Reintentar: no se duplicará.');
    } else {
      final = 'bloqueado';
      error('No se pudo confirmar la operación. Cierra esta ventana y comprueba la agenda actualizada antes de repetirla.');
      await cargar(true);
    }
  } finally {
    operacionAgenda = false;
    if (boton.isConnected) { boton.disabled = final === 'bloqueado'; boton.textContent = final === 'reintentar' ? 'Reintentar' : textoBoton; }
  }
}
const mostrarErrorEn = id => m => { const e = $(id); if (!e) return; e.textContent = m; e.hidden = !m; };
function avisarSiIncierta() {
  if (operacionIncierta) aviso('Hay una operación anterior sin confirmar. Comprueba la agenda antes de repetirla.', 6000);
}

// ── Nueva cita ──
async function abrirNuevaCita() {
  avisarSiIncierta();
  const inicial = typeof vista.filtro === 'number' ? vista.filtro : yo?.trabajadora_id ?? datos?.personal[0]?.id;
  const fechaIni = vista.fecha >= hoy() ? vista.fecha : hoy();
  abrirHoja('Nueva cita', `
    <div class="campo">
      <label for="nBuscar">Buscar clienta</label>
      <input id="nBuscar" type="search" placeholder="Nombre o teléfono" autocomplete="off">
      <div class="resultados" id="nResultados"></div>
    </div>
    <div class="dos">
      <div class="campo"><label for="nNombre">Nombre *</label><input id="nNombre" autocomplete="off"></div>
      <div class="campo"><label for="nApellido">Apellido</label><input id="nApellido" autocomplete="off"></div>
    </div>
    <div class="campo"><label for="nTelefono">Teléfono *</label><input id="nTelefono" type="tel" inputmode="tel" autocomplete="off"></div>
    <div class="campo"><label for="nTrab">Trabajadora *</label><select id="nTrab">${opcionesPersonal(inicial)}</select></div>
    <span class="rotulo">Servicios *</span>
    <div id="nServicios"><p class="ayuda">Cargando servicios…</p></div>
    <p class="resumen" id="nResumen"></p>
    <div class="campo"><label for="nFecha">Día *</label><input id="nFecha" type="date" min="${hoy()}" value="${fechaIni}"></div>
    <span class="rotulo">Hora *</span>
    <div id="nHoras" style="margin-bottom:14px"></div>
    <div class="campo"><label for="nNotas">Notas</label><textarea id="nNotas" maxlength="500"></textarea></div>
    <button class="btn" id="nGuardar" type="button">Guardar cita</button>
    <p class="error" id="nError" role="alert" hidden></p>`);

  const elegidos = new Set();
  let clienteId = 0, hora = null;

  // Clientas
  let buscando;
  $('nBuscar').addEventListener('input', () => {
    clearTimeout(buscando);
    const q = $('nBuscar').value.trim();
    if (q.length < 2) { $('nResultados').innerHTML = ''; return; }
    buscando = setTimeout(async () => {
      try {
        const lista = await rpc('buscar_clientas', { p_q: q });
        if ($('nBuscar')?.value.trim() !== q) return;
        $('nResultados').innerHTML = lista.length
          ? lista.map((c, i) => `<button type="button" data-i="${i}">${esc(`${c.nombre} ${c.apellido}`.trim())}${c.telefono ? ` · ${esc(c.telefono)}` : ''}</button>`).join('')
          : '<p class="ayuda">No está registrada: escribe sus datos abajo y se guardará como clienta nueva.</p>';
        $('nResultados').querySelectorAll('[data-i]').forEach(b => b.addEventListener('click', () => {
          const c = lista[Number(b.dataset.i)];
          clienteId = c.id;
          $('nNombre').value = c.nombre; $('nApellido').value = c.apellido; $('nTelefono').value = c.telefono;
          $('nBuscar').value = '';
          $('nResultados').innerHTML = `<p class="elegida">✓ Clienta registrada: ${esc(`${c.nombre} ${c.apellido}`.trim())}</p>`;
        }));
      } catch (err) { if ($('nBuscar')?.value.trim() === q) $('nResultados').innerHTML = `<p class="error">${esc(textoError(err))}</p>`; }
    }, 300);
  });
  // Si se cambia el teléfono, ya no es la clienta elegida (la app la buscará por el teléfono nuevo)
  $('nTelefono').addEventListener('input', () => { clienteId = 0; });

  const duracionElegida = () => (servicios || []).filter(s => elegidos.has(s.id)).reduce((t, s) => t + s.duracion, 0);
  const refrescarHoras = () => pintarHoras($('nHoras'),
    { trabajadora: Number($('nTrab').value), fecha: $('nFecha').value, duracion: duracionElegida() }, h => { hora = h; });

  function pintarServicios() {
    const p = persona(Number($('nTrab').value));
    const suyos = (servicios || []).filter(s => !esBonoServicio(s) && (!p?.secciones?.length || p.secciones.includes(s.seccion) || elegidos.has(s.id)));
    const grupos = [];
    for (const s of suyos) {
      let g = grupos.find(x => x.seccion === s.seccion);
      if (!g) grupos.push(g = { seccion: s.seccion, lista: [] });
      g.lista.push(s);
    }
    const abiertos = new Set([...$('nServicios').querySelectorAll('details[open]')].map(d => d.dataset.seccion));
    $('nServicios').innerHTML = grupos.length ? grupos.map(g => {
      const n = g.lista.filter(s => elegidos.has(s.id)).length;
      return `<details class="grupo" data-seccion="${esc(g.seccion)}"${abiertos.has(g.seccion) || n ? ' open' : ''}>
        <summary>${esc(g.seccion || 'Otros')}${n ? ` <span class="cuantos">· ${n}</span>` : ''}</summary>
        ${g.lista.map(s => `<label class="servicio"><input type="checkbox" value="${Number(s.id)}"${elegidos.has(s.id) ? ' checked' : ''}><span>${esc(s.nombre)}</span><small>${Number(s.duracion) || 0} min</small></label>`).join('')}
      </details>`;
    }).join('') : '<p class="ayuda">No hay servicios.</p>';
    const min = duracionElegida();
    $('nResumen').textContent = elegidos.size ? `${elegidos.size} servicio${elegidos.size === 1 ? '' : 's'} · ${min} min` : '';
  }

  $('nServicios').addEventListener('change', e => {
    if (e.target.type !== 'checkbox') return;
    const id = Number(e.target.value);
    e.target.checked ? elegidos.add(id) : elegidos.delete(id);
    pintarServicios(); refrescarHoras();
  });
  $('nTrab').addEventListener('change', () => { pintarServicios(); refrescarHoras(); });
  $('nFecha').addEventListener('change', refrescarHoras);

  try { await cargarServicios(); pintarServicios(); }
  catch (err) { $('nServicios').innerHTML = `<p class="error">${esc(textoError(err))}</p>`; }
  refrescarHoras();

  const envio = { funcion: 'equipo_crear', pendiente: null }, error = mostrarErrorEn('nError');
  $('nGuardar').addEventListener('click', () => enviarOperacion(envio, () => {
    const nombre = $('nNombre').value.trim(), telefono = $('nTelefono').value.trim();
    if (!nombre) return error('Escribe el nombre de la clienta.'), null;
    if (telefono.replace(/\D/g, '').length < 9) return error('Escribe un teléfono válido.'), null;
    if (!elegidos.size) return error('Elige al menos un servicio.'), null;
    if ([...elegidos].some(id => !(servicios || []).some(s => s.id === id && !esBonoServicio(s)))) return error('Selecciona únicamente servicios de sesión individual.'), null;
    if (!hora) return error('Elige la hora.'), null;
    return {
      p_trabajadora_id: Number($('nTrab').value), p_fecha: $('nFecha').value, p_hora: hora,
      p_servicio_ids: (servicios || []).filter(s => elegidos.has(s.id) && !esBonoServicio(s)).map(s => s.id),
      p_cliente_id: clienteId, p_nombre: nombre, p_apellido: $('nApellido').value.trim(), p_telefono: telefono,
      p_notas: $('nNotas').value.trim(),
    };
  }, {
    boton: $('nGuardar'), textoBoton: 'Guardar cita', error, alRechazo: refrescarHoras,
    alExito: async (r, args) => {
      cerrarHoja();
      vista.fecha = args.p_fecha; vista.modo = 'dia'; guardarVista();
      aviso(r.repetida ? 'Esta cita ya estaba enviada: no se ha duplicado. Pendiente de sincronización con el salón.'
        : r.hora ? `Cita enviada de ${r.hora} a ${r.fin}. Pendiente de sincronización con el salón.`
        : 'La cita consta como enviada. Pendiente de sincronización con el salón.', 5000);
      await cargar(true);
    },
  }));
}

// ── Acciones de una cita: mover o cancelar ──
function abrirAcciones(c) {
  const nombre = `${c.cliente_nombre} ${c.cliente_apellido}`.trim() || 'Sin nombre';
  abrirHoja('Cita', `
    <div class="ficha">
      <strong>${esc(nombre)}</strong>
      <span>${esc(may(fmt(c.fecha, { weekday: 'long', day: 'numeric', month: 'long' })))}, de ${hm(c.horas[0])} a ${finDe(c.horas)}</span>
      <span>${esc(c.servicios)} · con ${esc(persona(c.trabajadora_id)?.nombre || '¿?')}</span>
    </div>
    <div class="acciones">
      <button class="btn-sec" id="aMover" type="button">Cambiar hora, día o trabajadora</button>
      <button class="btn-peligro" id="aCancelar" type="button">Cancelar la cita</button>
    </div>`);
  $('aMover').addEventListener('click', () => abrirMover(c));
  $('aCancelar').addEventListener('click', () => abrirCancelar(c));
}

function abrirMover(c) {
  avisarSiIncierta();
  const nombre = `${c.cliente_nombre} ${c.cliente_apellido}`.trim() || 'Sin nombre';
  const min = c.horas.length * 30;
  abrirHoja('Mover cita', `
    <div class="ficha">
      <strong>${esc(nombre)}</strong>
      <span>Ahora: ${esc(fmt(c.fecha, { weekday: 'long', day: 'numeric', month: 'long' }))} a las ${hm(c.horas[0])} con ${esc(persona(c.trabajadora_id)?.nombre || '¿?')}</span>
      <span>${esc(c.servicios)} · ${min} min</span>
    </div>
    <div class="campo"><label for="mTrab">Trabajadora</label><select id="mTrab">${opcionesPersonal(c.trabajadora_id)}</select></div>
    <div class="campo"><label for="mFecha">Día</label><input id="mFecha" type="date" min="${hoy()}" value="${c.fecha}"></div>
    <span class="rotulo">Nueva hora</span>
    <div id="mHoras" style="margin-bottom:14px"></div>
    <button class="btn" id="mGuardar" type="button">Mover la cita</button>
    <p class="error" id="mError" role="alert" hidden></p>`);

  let hora = null;
  const refrescar = () => pintarHoras($('mHoras'),
    { trabajadora: Number($('mTrab').value), fecha: $('mFecha').value, duracion: min, ignorar: c.cita_id }, h => { hora = h; });
  $('mTrab').addEventListener('change', refrescar);
  $('mFecha').addEventListener('change', refrescar);
  refrescar();

  const envio = { funcion: 'equipo_mover', pendiente: null }, error = mostrarErrorEn('mError');
  $('mGuardar').addEventListener('click', () => enviarOperacion(envio, () => {
    if (!hora) return error('Elige la nueva hora.'), null;
    return conIdentidadCita({ p_cita_id: c.cita_id, p_trabajadora_id: Number($('mTrab').value), p_fecha: $('mFecha').value, p_hora: hora }, c);
  }, {
    boton: $('mGuardar'), textoBoton: 'Mover la cita', error, alRechazo: refrescar,
    alExito: async (r, args) => {
      cerrarHoja();
      vista.fecha = args.p_fecha;
      aviso(r.repetida ? 'Este cambio ya estaba enviado: no se ha duplicado.' : 'Cambio enviado. Pendiente de sincronización con el salón.', 5000);
      await cargar(true);
    },
  }));
}

function abrirCancelar(c) {
  avisarSiIncierta();
  const nombre = `${c.cliente_nombre} ${c.cliente_apellido}`.trim() || 'Sin nombre';
  abrirHoja('Cancelar cita', `
    <div class="ficha">
      <strong>${esc(nombre)}</strong>
      <span>${esc(may(fmt(c.fecha, { weekday: 'long', day: 'numeric', month: 'long' })))} a las ${hm(c.horas[0])}</span>
      <span>${esc(c.servicios)}</span>
    </div>
    <div class="campo"><label for="cMotivo">Motivo (opcional)</label><input id="cMotivo" maxlength="300" placeholder="Por ejemplo: ha llamado para anularla"></div>
    <button class="btn" id="cSi" type="button" style="background:var(--error)">Sí, cancelar la cita</button>
    <p class="error" id="cError" role="alert" hidden></p>`);

  const envio = { funcion: 'equipo_cancelar', pendiente: null };
  $('cSi').addEventListener('click', () => enviarOperacion(envio,
    () => conIdentidadCita({ p_cita_id: c.cita_id, p_motivo: $('cMotivo').value.trim() }, c), {
    boton: $('cSi'), textoBoton: 'Sí, cancelar la cita', error: mostrarErrorEn('cError'),
    alExito: async r => {
      cerrarHoja();
      aviso(r.repetida ? 'Esta cancelación ya estaba enviada: no se ha duplicado.' : 'Cancelación enviada. Pendiente de sincronización con el salón.', 5000);
      await cargar(true);
    },
  }));
}

// ══════════════════════════════════════════════════
//  FICHAR (registro de jornada)
// ══════════════════════════════════════════════════
let mesFichajes = hoy().slice(0, 7);   // 'AAAA-MM'
let fichajes = [], mesFichajesCargado=null;

// Días con sus tramos y el tiempo trabajado (igual que en la app del salón)
function jornadas(lista) {
  const anulados = new Set(lista.filter(f => f.tipo === 'anulacion').map(f => f.anula));
  const porDia = new Map();
  for (const f of lista) {
    const d = iso(new Date(f.momento));
    if (!porDia.has(d)) porDia.set(d, []);
    porDia.get(d).push(f);
  }
  return [...porDia.entries()].sort((a, b) => a[0] < b[0] ? 1 : -1).map(([dia, todos]) => {
    const validos = todos.filter(f => f.tipo !== 'anulacion' && !anulados.has(f.id)).sort((a, b) => new Date(a.momento) - new Date(b.momento));
    let total = 0, entrada = null, aviso = '';
    const tramos = [];
    for (const f of validos) {
      const t = new Date(f.momento);
      if (f.tipo === 'entrada') { if (entrada) { aviso = 'Hay una entrada sin su salida.'; tramos.push(`${horaDe(entrada)}–?`); } entrada = t; }
      else if (entrada) { total += (t - entrada) / 60000; tramos.push(`${horaDe(entrada)}–${horaDe(t)}`); entrada = null; }
      else { aviso = 'Hay una salida sin su entrada.'; tramos.push(`?–${horaDe(t)}`); }
    }
    if (entrada) { tramos.push(`${horaDe(entrada)}–…`); if (dia !== hoy()) aviso = 'Falta fichar la salida.'; }
    return { dia, todos, validos, total, aviso, tramos, abierta: !!entrada, corregido: todos.some(f => f.origen === 'correccion') };
  });
}

let consultaEstadoFichaje = null;
let versionEstadoFichaje = 0, ultimoEstadoFichaje = 0;

function pintarEstadoFichaje(registros, dia = hoy()) {
  ultimoEstadoFichaje = Date.now();
  const estado = $('estadoFichajeTab');
  estado.hidden = !yo?.trabajadora_id;
  if (estado.hidden) return;
  const j=jornadas(registros).find(jornada=>jornada.dia===dia);
  jornadaInicio={dia,total:j?.total||0,entrada:j?.abierta?Date.parse(j.validos.at(-1).momento):null}; pintarRelojInicio();
  const ultimo = j?.validos
    .filter(fichaje => fichaje.tipo === 'entrada' || fichaje.tipo === 'salida').at(-1);
  estado.textContent = ultimo
    ? (ultimo.tipo === 'entrada' ? 'Entrada' : 'Salida') + ' a las ' + horaDe(new Date(ultimo.momento))
    : 'Sin fichar hoy';
  recordarFichaje(j,dia);
}

function cargarEstadoFichaje() {
  if (!yo?.trabajadora_id || !sesion) return;
  const dia = hoy();
  const usuario = yo;
  if (consultaEstadoFichaje?.dia === dia && consultaEstadoFichaje.usuario === usuario) return;
  const version = ++versionEstadoFichaje;
  consultaEstadoFichaje = { dia, usuario };
  rpc('mis_fichajes', { p_desde: dia, p_hasta: dia }, { lectura: true }).then(registros => {
    if (yo === usuario && sesion && versionEstadoFichaje === version && hoy() === dia) pintarEstadoFichaje(registros, dia);
  }).catch(() => {
    if (yo === usuario && sesion && versionEstadoFichaje === version) {
      $('estadoFichajeTab').hidden = false;
      $('estadoFichajeTab').textContent = 'Sin confirmar'; jornadaInicio=null; pintarRelojInicio();
    }
  }).finally(() => {
    if (consultaEstadoFichaje?.dia === dia && consultaEstadoFichaje.usuario === usuario) consultaEstadoFichaje = null;
  });
}

let versionCargaFichajes=0, fichajeEnCurso=false;
async function cargarFichajes() {
  // Cada fichaje va a nombre de una trabajadora: el usuario del salón no ficha
  if (!yo?.trabajadora_id) {
    $('vistaFichar').innerHTML = `
      <div class="bloque">
        <h3>Fichar</h3>
        <p class="ayuda">Has entrado con el usuario del salón, que no es ninguna trabajadora, así que no puede fichar: cada fichaje va a nombre de quien lo hace.</p>
        <p class="ayuda" style="margin-top:10px">Para fichar, cada trabajadora entra en esta app con <strong>su propio usuario</strong>:
          su usuario tiene que estar en su ficha de la app del salón (Trabajadoras › editar › «Usuario para la app del móvil») y creado en Supabase.</p>
        <p class="ayuda" style="margin-top:10px">Los fichajes de todas se ven en el ordenador del salón, en Trabajadoras › Fichajes.</p>
      </div>`;
    return;
  }
  const usuario = yo, version=++versionCargaFichajes;
  const [a, m] = mesFichajes.split('-').map(Number);
  const desde = `${mesFichajes}-01`, hasta = iso(new Date(a, m, 0));
  if(mesFichajesCargado!==mesFichajes)fichajes=[];
  pintarFichar(true);
  try {
    const registros = await rpc('mis_fichajes', { p_desde: desde, p_hasta: hasta }, { lectura: true });
    if (version!==versionCargaFichajes||yo !== usuario || mesFichajes !== desde.slice(0, 7) || !sesion) return;
    fichajes = registros; mesFichajesCargado=mesFichajes;
    const dia = hoy();
    if (desde <= dia && dia <= hasta) {
      versionEstadoFichaje++;
      pintarEstadoFichaje(fichajes, dia);
    }
    pintarFichar();
  } catch (err) {
    if(version!==versionCargaFichajes||yo!==usuario)return;
    if (err instanceof SinSesion) { mostrarLogin(textoError(err)); return; }
    if(version===versionCargaFichajes&&yo===usuario&&sesion)$('vistaFichar').innerHTML = `<p class="error">${esc(textoError(err))}</p>`;
  }
}

function pintarFichar(cargando = false) {
  const esteMes = mesFichajes === hoy().slice(0, 7);
  const dias = jornadas(fichajes);
  const deHoy = esteMes ? dias.find(d => d.dia === hoy()) : null;
  const dentro = !!deHoy?.abierta;
  const desde = dentro ? deHoy.validos.filter(f => f.tipo === 'entrada').at(-1) : null;
  const total = dias.reduce((t, d) => t + d.total, 0);
  const [a, m] = mesFichajes.split('-').map(Number);
  const nombreMes = may(new Date(a, m - 1, 1).toLocaleDateString('es-ES', { month: 'long', year: 'numeric' }));

  $('vistaFichar').innerHTML = `
    ${esteMes ? `
      <div class="reloj">
        <div class="ahora" id="relojAhora">${horaDe(new Date())}</div>
        <div class="estado${dentro ? ' dentro' : ''}">${cargando ? 'Cargando…' : dentro ? `Trabajando desde las ${horaDe(new Date(desde.momento))}` : 'Ahora no estás fichada'}</div>
      </div>
      <button class="boton-fichar ${dentro ? 'salida' : 'entrada'}" id="btnFichar" type="button"${cargando || fichajeEnCurso ? ' disabled' : ''}>
        ${dentro ? 'Fichar la salida' : 'Fichar la entrada'}
      </button>
      <p class="error" id="errorFichar" role="alert" hidden></p>` : ''}
    <div class="bloque">
      <div class="fila" style="margin-bottom:6px">
        <button class="flecha" id="fAntes" type="button" aria-label="Mes anterior">‹</button>
        <div class="titulo-fecha">${esc(nombreMes)}<small>${dias.length ? `${duracion(total)} horas` : 'Sin fichajes'}</small></div>
        <button class="flecha" id="fDespues" type="button" aria-label="Mes siguiente"${esteMes ? ' disabled style="opacity:.3"' : ''}>›</button>
      </div>
      <p class="ayuda">${cargando?'Consultando registros…':`Horas cerradas: ${duracion(total)} · Días con fichajes: ${dias.length} · Jornadas abiertas: ${dias.filter(d=>d.abierta).length}`}</p>
      ${dias.map(d => `
        <div class="linea-f${d.aviso ? ' mal' : ''}">
          <span class="d">${esc(may(fmt(d.dia, { weekday: 'short', day: 'numeric' })))}</span>
          <span class="t">${esc(d.tramos.join(', '))}${d.aviso ? `<br>${esc(d.aviso)}` : ''}${d.corregido ? '<br>Corregido por el salón.' : ''}</span>
          <span class="n">${d.total ? duracion(d.total) : ''}</span>
        </div>`).join('') || '<p class="ayuda">No hay fichajes este mes.</p>'}
    </div>
    <p class="nota">La hora es la del servidor, no la del móvil. Si te equivocas o se te olvida fichar, díselo a Begoña: lo corrige ella desde el ordenador del salón.</p>`;

  $('fAntes').addEventListener('click', () => { mesFichajes = iso(new Date(a, m - 2, 1)).slice(0, 7); cargarFichajes(); });
  if (!esteMes) $('fDespues').addEventListener('click', () => { mesFichajes = iso(new Date(a, m, 1)).slice(0, 7); cargarFichajes(); });
  $('btnFichar')?.addEventListener('click', () => fichar(dentro ? 'salida' : 'entrada'));
}

async function fichar(tipo) {
  if(fichajeEnCurso||!sesion||!yo?.trabajadora_id||!['entrada','salida'].includes(tipo))return;
  const b=$('btnFichar'),usuario=yo;if(!b)return;
  fichajeEnCurso=true;b.disabled=true;b.textContent='Fichando…';
  let mensaje='';
  try{
    const r=await rpc('fichar',{p_tipo:tipo});
    if(yo!==usuario||!sesion)return;
    if(!r.ok)mensaje=r.error||'No se pudo fichar.';
    else aviso((tipo==='entrada'?'Entrada':'Salida')+' fichada a las '+r.hora+'.');
  }catch(err){mensaje='No se pudo confirmar el fichaje. Comprueba los registros antes de repetirlo.';}
  finally{
    try{if(yo===usuario&&sesion){await cargarFichajes();if(mensaje){const e=$('errorFichar');if(e){e.textContent=mensaje;e.hidden=false;}else aviso(mensaje);}}}
    finally{fichajeEnCurso=false;}
  }
}

// ══════════════════════════════════════════════════
//  EVENTOS
// ══════════════════════════════════════════════════
document.querySelectorAll('[data-vista]').forEach(b => b.addEventListener('click', () => {
  vista.modo = b.dataset.vista; guardarVista(); pintar();
}));
document.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => cambiarTab(b.dataset.tab)));
$('agendaHoyInicio').addEventListener('click',()=>{vista.fecha=hoy();vista.modo='dia';vista.filtro=yo?.trabajadora_id??'todas';cambiarTab('agenda');});
$('nuevaInicio').addEventListener('click', async () => { vista.fecha=hoy(); cambiarTab('agenda'); await cargar(); if(datos && semanaCargada===lunesDe(vista.fecha) && !agendaError && navigator.onLine) abrirNuevaCita(); else aviso('Actualiza la agenda y comprueba la conexión antes de crear una cita.'); });
new MutationObserver(() => { $('estadoInicio').textContent = $('estadoFichajeTab').textContent || 'Consulta tu estado de fichaje.'; }).observe($('estadoFichajeTab'), {childList:true,subtree:true,characterData:true});
$('btnAntes').addEventListener('click', () => { vista.fecha = masDias(vista.fecha, vista.modo === 'dia' ? -1 : -7); cargar(); });
$('btnDespues').addEventListener('click', () => { vista.fecha = masDias(vista.fecha, vista.modo === 'dia' ? 1 : 7); cargar(); });
$('btnHoy').addEventListener('click', () => { vista.fecha = hoy(); cargar(); });
$('btnSalir').addEventListener('click', () => salir());
$('salirPerfil').addEventListener('click',()=>{if(confirm('¿Cerrar sesión?')) salir();});
function tamTexto(v){const sizes={normal:'17px',grande:'23px',pequeno:'14px'};if(!Object.hasOwn(sizes,v))v='normal';document.documentElement.style.fontSize=sizes[v];$('tamTexto').value=v;escribir('equipo_texto',v);}
tamTexto(leer('equipo_texto')||'normal');
$('tamTexto').addEventListener('change',e=>tamTexto(e.target.value));
$('buscarCita').addEventListener('input',pintar);
// La última actividad se guarda (solo la hora, como mucho cada 30 s) para que el bloqueo por inactividad
// también se cumpla si el sistema cierra la app en segundo plano y se vuelve a abrir más tarde.
const LS_ACTIVIDAD='equipo_actividad';
let ultimaActividad=Date.now(), actividadGuardada=0;
function marcarActividad(){ultimaActividad=Date.now();if(sesion&&ultimaActividad-actividadGuardada>30000){actividadGuardada=ultimaActividad;escribir(LS_ACTIVIDAD,ultimaActividad);}}
const minutosBloqueo=()=>[5,15,30].includes(Number(leer('equipo_bloqueo')))?Number(leer('equipo_bloqueo')):15;
const sesionInactiva=()=>{const u=Number(leer(LS_ACTIVIDAD));return !Number.isFinite(u)||u<=0||Date.now()-u>=minutosBloqueo()*60000;};
$('bloqueoEquipo').value=String(minutosBloqueo());
$('bloqueoEquipo').addEventListener('change',e=>{escribir('equipo_bloqueo',Number(e.target.value));actividadGuardada=0;marcarActividad();});
function comprobarInactividad(){if(yo&&sesion&&Date.now()-ultimaActividad>=minutosBloqueo()*60000){salir('Sesión cerrada por inactividad. Vuelve a entrar.');return true;}return false;}
for(const evento of ['pointerdown','keydown','touchstart'])document.addEventListener(evento,()=>{if(!comprobarInactividad())marcarActividad();},{passive:true,capture:true});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)comprobarInactividad();});
setInterval(comprobarInactividad,15000);
for(const [id,clave] of [['avisosCitas','equipo_avisos_citas'],['avisosFichaje','equipo_avisos_fichaje']]){
 const control=$(id);control.checked=leer(clave)!==false;control.addEventListener('change',()=>escribir(clave,control.checked));
}
// ══════════════════════════════════════════════════
//  ESTADOS DE SINCRONIZACIÓN, AVISOS E HISTORIAL
//  Contrato con el servidor y el escritorio: _supabase/CONTRATO-SINCRONIZACION.md
// ══════════════════════════════════════════════════
const ESTADOS_SYNC = {
  pendiente:     { texto: 'Pendiente de sincronización', cls: 'etq-pend',      detalle: 'El ordenador del salón todavía no la ha recogido.' },
  sincronizada:  { texto: 'Sincronizada',                cls: 'etq-conf',      detalle: 'El salón la ha pasado a su agenda.' },
  conflicto:     { texto: 'Guardada con conflicto',      cls: 'etq-conflicto', detalle: 'Se ha conservado en la agenda del salón con un aviso que el salón revisará.' },
  rechazada:     { texto: 'Rechazada',                   cls: 'etq-anul',      detalle: 'El salón no la ha aplicado: no está en su agenda.' },
  indeterminada: { texto: 'Sin confirmar',               cls: 'etq-hecha',     detalle: 'El salón la ha procesado, pero no hay datos suficientes para confirmar el resultado.' },
};
const TIPOS_OP = { crear: 'Nueva cita', mover: 'Cambio de cita', cancelar: 'Cancelación', confirmar: 'Confirmación de la clienta' };
// Nunca «rechazada» ni «sincronizada» si el servidor no lo dice expresamente
// Un único sistema de estados: «conservada_conflicto» (PR #12 / servidor anterior) es el mismo «conflicto».
// Sin estado oficial, «rechazado» no basta para decir «rechazada» (antes significaba solo «resultado con texto»).
function estadoOperacion(r) {
  if (!r || typeof r !== 'object') return 'indeterminada';
  const estado = r.estado === 'conservada_conflicto' ? 'conflicto' : r.estado;
  if (Object.hasOwn(ESTADOS_SYNC, estado)) return r.aplicado === false && estado !== 'pendiente' ? 'pendiente' : estado;
  if (r.aplicado === false) return 'pendiente';
  return r.conservada === true ? 'conflicto' : 'indeterminada';
}
// Mover o cancelar en conflicto/rechazado: dónde sigue la cita original (la propuesta es fecha/hora)
function textoCitaActual(r) {
  const a = r?.cita_actual;
  if (!a || typeof a !== 'object') return '';
  if (a.estado === 'cancelada') return 'La cita está cancelada en la agenda del salón.';
  const donde = [fechaCorta(a.fecha), a.hora ? 'a las ' + a.hora : ''].filter(Boolean).join(' ');
  return donde ? 'La cita sigue en la agenda del salón: ' + donde + '.' : '';
}
const requiereRevision = r => r?.revisar === true || ['conflicto', 'indeterminada'].includes(estadoOperacion(r));
const fechaCorta = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s ?? '')) ? fmt(s, { weekday: 'short', day: 'numeric', month: 'short' }) : '';

let operaciones = null, operacionesHora = 0;
function recibirResultados(resultados) {
  if (!Array.isArray(resultados)) { operaciones = null; pintarResultadosEquipo(undefined); return; }
  operaciones = resultados; operacionesHora = Date.now();
  const textos = [];
  if (operacionIncierta && resultados.some(r => r?.solicitud && r.solicitud === operacionIncierta.solicitud)) {
    operacionIncierta = null; textos.push('La operación que no se pudo confirmar sí consta en el servidor: no hace falta repetirla.');
  }
  textos.push(avisarResultados(resultados));
  const texto = textos.filter(Boolean).join(' ');
  if (texto) aviso(texto, 8000, 1);
  pintarResultadosEquipo(resultados);
  pintarHistorial();
}

// Un aviso por operación y estado, también entre sesiones (solo se guardan identificadores, por usuario)
const LS_AVISOS_SYNC = 'equipo_avisos_sync';
// W4: la identidad entre sesiones es la cuenta de Auth (sub del token), nunca el número de la ficha, que puede cambiar
function cuentaActual() {
  try {
    const p = String(sesion?.access_token || '').split('.')[1];
    const j = p ? JSON.parse(atob(p.replace(/-/g, '+').replace(/_/g, '/'))) : null;
    return typeof j?.sub === 'string' ? j.sub : '';
  } catch { return ''; }
}
function avisarResultados(resultados) {
  if (!yo || !Array.isArray(resultados)) return '';
  const usuario = cuentaActual() || 'sin-cuenta';
  const guardado = leer(LS_AVISOS_SYNC);
  const porUsuario = guardado && typeof guardado.porUsuario === 'object' && guardado.porUsuario ? guardado.porUsuario : {};
  const vistos = new Set(Array.isArray(porUsuario[usuario]) ? porUsuario[usuario] : []);
  const cuenta = { conflicto: 0, rechazada: 0, indeterminada: 0 };
  for (const r of resultados) {
    const e = estadoOperacion(r);
    if (!Object.hasOwn(cuenta, e) || r?.id == null) continue;
    const clave = String(r.id) + ':' + e;
    if (vistos.has(clave)) continue;
    vistos.add(clave); cuenta[e]++;
  }
  if (!cuenta.conflicto && !cuenta.rechazada && !cuenta.indeterminada) return '';
  porUsuario[usuario] = [...vistos].slice(-200);
  escribir(LS_AVISOS_SYNC, { porUsuario: Object.fromEntries(Object.entries(porUsuario).slice(-10)) });
  const n = (k, uno, varios) => cuenta[k] ? (cuenta[k] === 1 ? '1 ' + uno : cuenta[k] + ' ' + varios) : '';
  return [n('conflicto', 'operación guardada con conflicto: el salón la revisará', 'operaciones guardadas con conflicto: el salón las revisará'),
          n('rechazada', 'operación rechazada por el salón', 'operaciones rechazadas por el salón'),
          n('indeterminada', 'operación sin confirmar por el salón', 'operaciones sin confirmar por el salón')]
    .filter(Boolean).join(' · ') + '. Consulta Perfil › Sincronización.';
}

function pintarResultadosEquipo(resultados) {
  const cont = $('resultadosEquipo');
  if (!Array.isArray(resultados)) {
    cont.textContent = agendaError ? 'No se han podido comprobar los resultados del salón.' : 'Confirmación del salón todavía no disponible.';
    return;
  }
  const revisar = resultados.filter(requiereRevision).length;
  cont.innerHTML = (agendaError && operacionesHora ? `<p class="ajuste-ayuda">No se han podido comprobar ahora. Resultados consultados a las ${esc(horaDe(new Date(operacionesHora)))}.</p>` : '')
    + (resultados.length
      ? resultados.slice(0, 3).map(r => '<p>' + esc(TIPOS_OP[r?.tipo] || 'Operación') + ' · ' + esc(fechaCorta(r?.fecha)) + ' · ' + esc(ESTADOS_SYNC[estadoOperacion(r)].texto) + '</p>').join('')
        + (revisar ? `<p class="ajuste-ayuda">${revisar === 1 ? '1 operación necesita' : revisar + ' operaciones necesitan'} revisión del salón.</p>` : '')
        + '<button class="btn-sec" type="button" data-historial>Ver historial de operaciones</button>'
      : '<p>No hay operaciones recientes.</p>');
}

function htmlOperacion(r) {
  const est = ESTADOS_SYNC[estadoOperacion(r)];
  const creado = Date.parse(r?.creado);
  const cuando = Number.isFinite(creado) ? new Date(creado).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'fecha desconocida';
  const cita = [fechaCorta(r?.fecha), r?.hora ? 'a las ' + r.hora : '', r?.clienta ? '· ' + r.clienta : ''].filter(Boolean).join(' ');
  return `<div class="operacion">
    <div class="arriba"><strong>${esc(TIPOS_OP[r?.tipo] || 'Operación')}</strong><span class="etiqueta ${est.cls}">${esc(est.texto)}</span></div>
    <p>Enviada: ${esc(cuando)}${r?.autor ? ' · por ' + esc(r.autor) : ''}</p>
    ${cita ? `<p>${r?.tipo === 'mover' ? 'Nueva hora propuesta' : 'Cita'}: ${esc(cita)}</p>` : ''}
    <p>${esc(r?.mensaje ? 'Nota del salón: ' + r.mensaje : est.detalle)}</p>
    ${textoCitaActual(r) ? `<p>${esc(textoCitaActual(r))}</p>` : ''}
    ${requiereRevision(r) ? '<p class="revisar">Necesita revisión del salón.</p>' : ''}
  </div>`;
}

const TITULO_HISTORIAL = 'Historial de operaciones';
function pintarHistorial() {
  if ($('hoja').hidden || $('hojaTitulo').textContent !== TITULO_HISTORIAL) return;
  const lista = Array.isArray(operaciones) ? operaciones : null;
  $('hojaCuerpo').innerHTML = `<p class="ajuste-ayuda">${yo?.salon
      ? 'Como usuario del salón ves las operaciones hechas desde el móvil por todo el equipo en los últimos 14 días.'
      : 'Solo se muestran tus operaciones de los últimos 14 días.'}</p>
    ${agendaError || !navigator.onLine ? `<p class="ajuste-ayuda">No se ha podido actualizar${operacionesHora ? `: información de las ${esc(horaDe(new Date(operacionesHora)))}` : ''}.</p>` : ''}
    <section class="inicio-card">${lista === null ? '<p>El historial todavía no está disponible en el servidor.</p>'
      : lista.length ? lista.map(htmlOperacion).join('') : '<p>No hay operaciones recientes.</p>'}</section>
    <button class="btn-sec" type="button" data-actualizar-historial>Actualizar</button>`;
}
function abrirHistorial() { abrirHoja(TITULO_HISTORIAL, ''); pintarHistorial(); }
$('resultadosEquipo').addEventListener('click', e => { if (e.target.closest('[data-historial]')) abrirHistorial(); });
$('hojaCuerpo').addEventListener('click', async e => {
  const b = e.target.closest('[data-actualizar-historial]'); if (!b) return;
  b.disabled = true; b.textContent = 'Actualizando…';
  try { await cargar(true); } finally { if (b.isConnected) pintarHistorial(); }
});
function detectarCambiosAgenda(d,lunes){
 if(!yo||!sesion||!Array.isArray(d?.citas))return;
 const mapa=new Map();
 for(const c of d.citas){if(c.fecha<hoy()||(yo.trabajadora_id&&c.trabajadora_id!==yo.trabajadora_id))continue;const id=c.cita_id??c.id;if(id==null)continue;mapa.set(String(id),c.estado);}
 const anterior=resumenAvisos;resumenAvisos={lunes,usuario:yo,mapa};
 if(!anterior||anterior.lunes!==lunes||anterior.usuario!==yo||!$('avisosCitas').checked)return;
 let nuevas=0,canceladas=0;
 for(const [id,estado] of mapa){if(!anterior.mapa.has(id)&&['pendiente','confirmada'].includes(estado))nuevas++;if(estado==='cancelada'&&anterior.mapa.has(id)&&anterior.mapa.get(id)!=='cancelada')canceladas++;}
 if(nuevas||canceladas)aviso([nuevas? 'Nuevas citas: '+nuevas:'',canceladas?'Citas canceladas: '+canceladas:''].filter(Boolean).join(' · '));
}
function recordarFichaje(j,dia){
 if(!$('avisosFichaje').checked||!yo?.trabajadora_id||dia!==hoy()||semanaCargada!==lunesDe(dia)||agendaError||agendaDesactualizada()||!navigator.onLine)return;
 const h=horarioDe(dia);if(!h||h.cerrado||diaDe(yo.trabajadora_id,dia)?.tipo!=='trabaja')return;
 const ahora=enMinutos(horaDe(new Date())),inicio=enMinutos(h.apertura),fin=enMinutos(h.cierre);
 const tipo=!j?.validos?.length&&ahora>=inicio&&ahora<fin?'entrada':j?.abierta&&ahora>=fin?'salida':null;
 if(!tipo)return;const clave=dia+':'+tipo;if(recordatoriosVistos.has(clave))return;if(aviso('Recuerda revisar tu fichaje de '+tipo+'.'))recordatoriosVistos.add(clave);
}
$('cambiarClave').addEventListener('click',()=>{
 abrirHoja('Cambiar contraseña','<form id="formClave"><div class="campo"><label for="claveActual">Contraseña actual</label><input id="claveActual" type="password" autocomplete="current-password" required></div><div class="campo"><label for="claveNueva">Nueva contraseña (mínimo 12 caracteres)</label><input id="claveNueva" type="password" autocomplete="new-password" minlength="12" required></div><div class="campo"><label for="claveRepite">Repite la nueva contraseña</label><input id="claveRepite" type="password" autocomplete="new-password" minlength="12" required></div><p class="ayuda">Usa una contraseña única. Después del cambio tendrás que volver a iniciar sesión.</p><button id="guardarClave" class="btn" type="submit">Cambiar contraseña</button><p id="errorClave" class="error" role="alert"></p></form>');
 const form=$('formClave'),boton=$('guardarClave'),error=$('errorClave');
 form.addEventListener('submit',async e=>{
  e.preventDefault();if(operacionAgenda||!sesion)return;
  const actual=$('claveActual').value,nueva=$('claveNueva').value,repite=$('claveRepite').value;
  if(nueva.length<12||nueva!==repite||nueva===actual){error.textContent='Comprueba que las contraseñas nuevas coinciden, tienen al menos 12 caracteres y son distintas de la actual.';return;}
  const gen=generacionSesion;operacionAgenda=true;boton.disabled=true;error.textContent='';
  try{
   const cred=await token();if(gen!==generacionSesion)return;
   const cab={apikey:SUPABASE_KEY,Authorization:'Bearer '+cred,'Content-Type':'application/json'};
   const perfil=await peticionEquipo(SUPABASE_URL+'/auth/v1/user',{headers:cab,cache:'no-store'});
   if(!perfil.ok)throw Error('No se pudo verificar la cuenta.');
   const usuario=await perfil.json();if(!usuario.email||gen!==generacionSesion)return;
   const ver=await peticionEquipo(SUPABASE_URL+'/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:SUPABASE_KEY,'Content-Type':'application/json'},body:JSON.stringify({email:usuario.email,password:actual})});
   if(!ver.ok){error.textContent=ver.status===400?'No se pudo verificar la contraseña actual.':'No se pudo verificar la cuenta. Inténtalo más tarde.';return;}
   const temporal=await ver.json();
   if(!temporal.access_token||temporal.user?.id!==usuario.id||gen!==generacionSesion)return;
   try{
    const cambio=await peticionEquipo(SUPABASE_URL+'/auth/v1/user',{method:'PUT',headers:{...cab,Authorization:'Bearer '+temporal.access_token},body:JSON.stringify({password:nueva,current_password:actual})});
    if(gen!==generacionSesion)return;
    if(!cambio.ok){error.textContent='Supabase no ha aceptado el cambio. Comprueba los requisitos de contraseña o contacta con Begoña si requiere verificación adicional.';return;}
    await salir();aviso('Contraseña cambiada. Entra con la nueva contraseña.');
   }finally{fetch(SUPABASE_URL+'/auth/v1/logout?scope=local',{method:'POST',headers:{apikey:SUPABASE_KEY,Authorization:'Bearer '+temporal.access_token}}).catch(()=>{});}
  }catch{if(form.isConnected)error.textContent='No se pudo confirmar el cambio. Antes de repetirlo, comprueba si puedes entrar con la nueva contraseña.';}
  finally{operacionAgenda=false;if(form.isConnected){form.reset();boton.disabled=false;}}
 });
});
function pintarConexion(){ $('estadoConexion').textContent=navigator.onLine?'Red disponible (no garantiza conexión con el servidor).':'Sin conexión a Internet. Los cambios requieren conexión.'; }
window.addEventListener('online',pintarConexion);window.addEventListener('offline',()=>{pintarConexion();if(yo){pintarResumenInicio();if(datos)pintarPie();pintarHistorial();}});pintarConexion();
$('consultarClientas').addEventListener('click',()=>{
 abrirHoja('Buscar clientas','<div class="campo"><label for="consultaClienta">Nombre o teléfono</label><input id="consultaClienta" type="search" autocomplete="off" maxlength="80"></div><div id="consultaResultados" role="status">Escribe al menos dos caracteres.</div>');
 const campo=$('consultaClienta'), salida=$('consultaResultados'), usuario=yo;let timer,version=0;
 campo.addEventListener('input',()=>{clearTimeout(timer);const v=++version,q=campo.value.trim();salida.textContent=q.length<2?'Escribe al menos dos caracteres.':'Buscando…';if(q.length<2)return;timer=setTimeout(async()=>{if(!campo.isConnected||yo!==usuario||!sesion)return;try{const lista=await rpc('buscar_clientas',{p_q:q});if(!campo.isConnected||yo!==usuario||v!==version)return;salida.innerHTML=lista.map(c=>'<div class="inicio-card"><strong>'+esc([c.nombre,c.apellido].filter(Boolean).join(' '))+'</strong><p>'+esc(c.telefono||'Sin teléfono')+'</p></div>').join('')||'Sin resultados.';}catch(e){if(campo.isConnected&&v===version)salida.textContent='No se pudo consultar. Inténtalo de nuevo.';}},350);});
});
$('consultarServicios').addEventListener('click',async()=>{
 abrirHoja('Catálogo de servicios','<div class="campo"><label for="consultaServicio">Buscar servicio</label><input id="consultaServicio" type="search"></div><div id="catalogoResultados" role="status">Cargando…</div>');
 const campo=$('consultaServicio'),salida=$('catalogoResultados'),usuario=yo;
 try{const lista=await cargarServicios();if(!campo.isConnected||yo!==usuario)return;const pintarLista=()=>{const q=normalizarConsulta(campo.value);salida.innerHTML=lista.filter(s=>normalizarConsulta(s.nombre).includes(q)).map(s=>'<div class="inicio-card"><strong>'+esc(s.nombre)+'</strong><p>'+esc(s.duracion)+' min'+(s.precio!=null?' · '+esc(s.precio)+' €':'')+'</p></div>').join('')||'Sin resultados.';};campo.addEventListener('input',pintarLista);pintarLista();}catch(e){if(campo.isConnected)salida.textContent='No se pudo cargar el catálogo.';}
});
let instalacionPendiente=null;
const modoInstalado=window.matchMedia('(display-mode: standalone)');
function pintarInstalacion(){
 const instalada=modoInstalado.matches||navigator.standalone===true;
 const ios=/iPad|iPhone|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
 $('instalarEquipo').hidden=instalada||!instalacionPendiente;
 $('instalarEstado').textContent=instalada?'Aplicación instalada.':instalacionPendiente?'Pulsa el botón para abrir la confirmación de instalación.':ios?'En Safari, pulsa Compartir y Añadir a pantalla de inicio.': 'Abre el menú de Chrome o Edge y busca Instalar aplicación o Añadir a pantalla de inicio, si está disponible.';
}
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();instalacionPendiente=e;pintarInstalacion();});
window.addEventListener('appinstalled',()=>{instalacionPendiente=null;$('instalarEquipo').hidden=true;$('instalarEstado').textContent='Instalación completada.';});
modoInstalado.addEventListener?.('change',pintarInstalacion);
$('instalarEquipo').addEventListener('click',async()=>{const p=instalacionPendiente;if(!p)return;instalacionPendiente=null;$('instalarEquipo').disabled=true;try{await p.prompt();await p.userChoice;}catch{}finally{$('instalarEquipo').disabled=false;pintarInstalacion();}});
pintarInstalacion();
$('prefAgenda').addEventListener('change',e=>{vista.modo=e.target.value;guardarVista();pintar();});
$('prefFiltro').addEventListener('change',e=>{vista.filtro=e.target.value==='propia'&&yo?.trabajadora_id?yo.trabajadora_id:'todas';guardarVista();pintar();});
$('syncManual').addEventListener('click',async()=>{const b=$('syncManual');b.disabled=true;$('estadoSync').textContent='Actualizando…';try{await cargar(true);cargarEstadoFichaje();}finally{b.disabled=false;}});
$('btnNueva').addEventListener('click', () => { if (datos && semanaCargada===lunesDe(vista.fecha) && !agendaError && navigator.onLine) abrirNuevaCita(); else aviso('Actualiza la agenda y comprueba la conexión antes de crear una cita.'); });
$('chips').addEventListener('click', e => {
  const b = e.target.closest('[data-filtro]'); if (!b) return;
  vista.filtro = b.dataset.filtro === 'todas' ? 'todas' : Number(b.dataset.filtro);
  guardarVista(); pintar();
});
function tocarContenido(e) {
  if (e.target.closest('a')) return;   // el teléfono abre la llamada
  const d = e.target.closest('[data-dia]');
  if (d) { vista.fecha = d.dataset.dia; vista.modo = 'dia'; guardarVista(); pintar(); window.scrollTo(0, 0); return; }
  const proxima = e.target.closest('[data-proxima]');
  if (proxima) {
    const cita = datos?.citas.find(x => String(x.id) === proxima.dataset.proxima);
    if (cita && editable(cita)) abrirAcciones(cita);
    else if (cita) abrirHoja('Cita', `<div class="ficha">
      <strong>${esc([cita.cliente_nombre, cita.cliente_apellido].filter(Boolean).join(' ') || 'Sin nombre')}</strong>
      <span>${esc(hm(cita.horas[0]))} – ${esc(finDe(cita.horas))}</span>
      <span>${esc(cita.servicios || '')}</span>
    </div>`);
    return;
  }
  const c = e.target.closest('[data-cita]');
  if (c) { const cita = datos?.citas.find(x => x.id === c.dataset.cita); if (cita && editable(cita)) abrirAcciones(cita); }
}
$('contenido').addEventListener('click', tocarContenido);
$('contenido').addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-cita]')) { e.preventDefault(); tocarContenido(e); } });

// Se pone al día al volver a la app y cada minuto mientras está abierta (no si hay un formulario abierto
// ni sin conexión: al volver la conexión se actualiza sola). El estado del fichaje, cada 5 minutos.
function ponerAlDia() {
  if (document.hidden || !navigator.onLine || hojaAbierta || operacionAgenda) return;
  if (sesion && !yo && !$('pantallaLogin').hidden && !arrancando) { reintentarArranque(); return; }
  if (!yo || !sesion || comprobarInactividad()) return;
  const fichajeViejo = Date.now() - ultimoEstadoFichaje > 5 * 60000;
  if (vista.tab === 'agenda') {
    cargar(true);
    if (fichajeViejo) cargarEstadoFichaje();
  } else if (vista.tab === 'inicio') {
    vista.fecha=hoy(); cargar(true); if (fichajeViejo) cargarEstadoFichaje();
  } else if (vista.tab === 'fichar') {
    if(fichajeEnCurso)return;
    cargarFichajes();
    if (mesFichajes !== hoy().slice(0, 7)) cargarEstadoFichaje();
  }
}
document.addEventListener('visibilitychange', ponerAlDia);
window.addEventListener('online', ponerAlDia);
setInterval(ponerAlDia, 60000);
setInterval(() => { if(yo&&vista.tab==='inicio')pintarResumenInicio(); const r = $('relojAhora'); if (r) r.textContent = horaDe(new Date()); }, 10000);

// ── Arranque ──
// Si falla por la red, la sesión guardada se conserva y se vuelve a intentar al recuperar la conexión
let arrancando = false;
async function reintentarArranque() {
  if (arrancando || !sesion) return;
  arrancando = true;
  try { await empezar(); }
  catch (err) { if (!(err instanceof OperacionObsoleta)) mostrarLogin(mensajeInicio(err) + (sesion && esTemporal(err) ? ' Se volverá a intentar al recuperar la conexión.' : '')); }
  finally { arrancando = false; }
}
(async () => {
  if (!sesion) { mostrarLogin(); return; }
  if (sesionInactiva()) { salir('Sesión cerrada por inactividad. Vuelve a entrar.'); return; }
  await reintentarArranque();
})();

if ('serviceWorker' in navigator) {
 const teniaControl=!!navigator.serviceWorker.controller;
 let avisoVersion=false;
 navigator.serviceWorker.addEventListener('controllerchange',()=>{
   if(!teniaControl||avisoVersion)return;avisoVersion=true;
   const panel=document.createElement('section');panel.className='inicio-card';panel.setAttribute('role','status');
   const texto=document.createElement('p');texto.textContent='Hay una nueva versión de Equipo. Guarda los cambios pendientes antes de actualizar.';
   const boton=document.createElement('button');boton.type='button';boton.className='btn';boton.textContent='Actualizar aplicación';
   boton.addEventListener('click',()=>{if(hojaAbierta||fichajeEnCurso||operacionAgenda){aviso('Termina la operación abierta antes de actualizar.');return;}location.reload();});
   panel.append(texto,boton);$('pantallaApp').prepend(panel);
 });
 navigator.serviceWorker.register('sw.js').catch(()=>{});
}
