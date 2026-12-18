// Comprobaciones de Equipo sin dependencias: node --test equipo/tests/check.cjs
// Extraen fragmentos reales de equipo/index.html y los ejecutan en contextos aislados (node:vm) con
// datos ficticios y simulaciones de red. Las pruebas contra PostgreSQL están en _supabase/pruebas/.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),test=require('node:test');
const html=fs.readFileSync('equipo/index.html','utf8'),sw=fs.readFileSync('equipo/sw.js','utf8');
const migracion=fs.readFileSync('_supabase/2026-12-11-equipo-contrato-sincronizacion.sql','utf8');
const app=fs.readFileSync('equipo/app.js','utf8');
const scripts=[app,...[...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m=>m[1]).filter(s=>s.trim())];
const principal=app;
function bloque(desde,hasta){const a=principal.indexOf(desde),b=principal.indexOf(hasta,a+desde.length);assert.ok(a>=0&&b>a,'No se encuentra el bloque '+desde);return principal.slice(a,b);}
const ESC=bloque('const esc =','\n');
// Perezoso: los contextos solo lo necesitan si app.js lo usa; la prueba de Perfil lo exige explícitamente
const estadoSync=()=>principal.includes('function lineasEstadoSync(')?bloque('function lineasEstadoSync(','// Cuándo envió datos'):'';
const CLASES='class SinSesion extends Error {} class OperacionObsoleta extends Error {}';
function memoria(){const datos=new Map();return{datos,leer:k=>datos.has(k)?JSON.parse(datos.get(k)):null,escribir:(k,v)=>v==null?datos.delete(k):datos.set(k,JSON.stringify(v))};}
function elementos(){const m=new Map();return id=>{if(!m.has(id))m.set(id,{id,textContent:'',innerHTML:'',hidden:false,value:'',disabled:false,classList:{add(){},remove(){}}});return m.get(id);};}

// ── Estructura ──
test('JavaScript de Equipo compila',()=>{assert.ok(scripts.length);for(const s of scripts)new vm.Script(s);});
test('Service worker compila',()=>new vm.Script(sw));
test('Identificadores estáticos únicos',()=>{const markup=html.split('<script>')[0];const ids=[...markup.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);assert.equal(ids.length,new Set(ids).size);});
test('Controles principales presentes',()=>{for(const id of ['pantallaApp','pantallaLogin','vistaInicio','vistaAgenda','vistaFichar','vistaPerfil','buscarCita','cambiarClave','avisosCitas','avisosFichaje','bloqueoEquipo','resultadosEquipo','syncManual'])assert.ok(html.includes('id="'+id+'"'),id);});

// ── Caché y privacidad ──
test('Cache no intercepta API ni recursos ajenos',()=>{const handlers={};const scope='https://example.test/equipo/';vm.runInNewContext(sw,{URL,Set,self:{registration:{scope},addEventListener:(k,f)=>handlers[k]=f}});for(const url of ['https://db.example.test/rest/v1/rpc/agenda_equipo','https://db.example.test/auth/v1/token?grant_type=password','https://example.test/otra.html',scope+'index.html?private=1'])handlers.fetch({request:{method:'GET',url},respondWith:()=>assert.fail(url)});handlers.fetch({request:{method:'POST',url:scope},respondWith:()=>assert.fail('POST')});});
test('Cache devuelve recurso público guardado si falla la red',async()=>{
 const handlers={},scope='https://example.test/equipo/',saved={kind:'cached'};
 vm.runInNewContext(sw,{URL,Set,self:{registration:{scope},addEventListener:(k,f)=>handlers[k]=f},caches:{open:async()=>({match:async()=>saved})},fetch:async()=>{throw Error('offline')}});
 let result;handlers.fetch({request:{method:'GET',url:scope+'index.html',mode:'navigate'},respondWith:p=>result=p});assert.equal(await result,saved);
});
test('Peticiones a Supabase sin caché del navegador',()=>{assert.match(bloque('function peticionEquipo(','\n'),/cache:'no-store'/);});

// ── Sesión y red ──
function authContext(fetcher,extra={}){
 const ctx=vm.createContext({fetch:fetcher,AbortSignal,AbortController,setTimeout,Date,TypeError,SUPABASE_URL:'https://example.test',SUPABASE_KEY:'test',LS_SESION:'test_session',leer:()=>({access_token:'old',refresh_token:'refresh',expira:Date.now()+60000}),escribir:()=>{},...extra});
 vm.runInContext(bloque('class SinSesion','async function salir(')+';globalThis.api={rpc,token,olvidarSesion,limiteTiempo,get:()=>sesion,set:s=>{sesion=s;}};',ctx);
 return ctx.api;
}
const respuesta=(status,cuerpo='')=>({ok:status<300,status,text:async()=>typeof cuerpo==='string'?cuerpo:JSON.stringify(cuerpo),json:async()=>typeof cuerpo==='string'?JSON.parse(cuerpo||'{}'):cuerpo});
test('Respuesta antigua no invalida sesión nueva',async()=>{
 let resolve,started;const ready=new Promise(r=>started=r);const api=authContext(()=>new Promise(r=>{resolve=r;started();}));
 const p=api.rpc('agenda_equipo');await ready;
 api.olvidarSesion();api.set({access_token:'new',expira:Date.now()+60000});resolve(respuesta(401));
 await assert.rejects(p,e=>e.constructor.name==='OperacionObsoleta');assert.equal(api.get().access_token,'new');
});
test('Error temporal de servidor no borra sesión',async()=>{
 const api=authContext(async()=>respuesta(503));
 await assert.rejects(api.rpc('agenda_equipo'));assert.equal(api.get().access_token,'old');
});
test('401 sin renovación posible borra credenciales',async()=>{
 const api=authContext(async()=>respuesta(401,{}));
 await assert.rejects(api.rpc('agenda_equipo'),e=>e.constructor.name==='SinSesion');assert.equal(api.get(),null);
});
test('401 con token caducado en el servidor: renueva una vez y repite',async()=>{
 const llamadas=[];const api=authContext(async(url,op)=>{llamadas.push(url);
  if(url.includes('/auth/v1/token'))return respuesta(200,{access_token:'nuevo',refresh_token:'r2',expires_in:3600});
  return op.headers.Authorization==='Bearer nuevo'?respuesta(200,'{"ok":true}'):respuesta(401);});
 assert.equal(JSON.stringify(await api.rpc('equipo_crear',{})),'{"ok":true}');
 assert.equal(llamadas.filter(u=>u.includes('/rpc/')).length,2);assert.equal(llamadas.filter(u=>u.includes('/token')).length,1);
 assert.equal(api.get().access_token,'nuevo');
});
test('Lecturas: un único reintento ante error temporal',async()=>{
 let n=0;const api=authContext(async()=>++n===1?respuesta(503):respuesta(200,'[1]'));
 assert.equal(JSON.stringify(await api.rpc('agenda_equipo',{},{lectura:true})),'[1]');assert.equal(n,2);
 n=0;const api2=authContext(async()=>{n++;throw new TypeError('sin red');});
 await assert.rejects(api2.rpc('agenda_equipo',{},{lectura:true}),TypeError);assert.equal(n,2);
});
test('Escrituras nunca se reintentan solas',async()=>{
 for(const fallo of [()=>respuesta(503),()=>{throw new TypeError('sin red');},()=>respuesta(504)]){
  let n=0;const api=authContext(async()=>{n++;return fallo();});
  await assert.rejects(api.rpc('equipo_crear',{p_solicitud:'x'}));assert.equal(n,1);
 }
});
test('Error del servidor no expone su mensaje técnico',async()=>{
 const api=authContext(async()=>respuesta(400,{message:'relation "cambios" violates constraint xyz',code:'23514'}));
 const err=await api.rpc('equipo_crear').catch(e=>e);assert.equal(err.status,400);
 const ctx=vm.createContext({});vm.runInContext(CLASES+';'+bloque('function textoError(','// ══')+';globalThis.t=textoError;globalThis.S=SinSesion;',ctx);
 for(const e of [err,Object.assign(Error('stack trace secreto'),{status:500}),Object.assign(Error('x'),{status:429}),new TypeError('fetch'),new ctx.S()])assert.ok(!/secreto|cambios|constraint/.test(ctx.t(e)),ctx.t(e));
});
test('Límite de tiempo funciona sin AbortSignal.timeout (Safari iOS 15)',()=>{
 const api=authContext(async()=>respuesta(200),{AbortSignal:{},AbortController});
 const s=api.limiteTiempo(10);assert.equal(typeof s.aborted,'boolean');
});

// ── Fichajes ──
test('Fichaje mantiene exclusión durante reconciliación',async()=>{
 const codigo=bloque('async function fichar(tipo)','// ═');
 let calls=0,release,started;const ready=new Promise(r=>started=r);
 const button={disabled:false,textContent:''};
 const ctx=vm.createContext({fichajeEnCurso:false,sesion:{},yo:{trabajadora_id:1},$:()=>button,rpc:async()=>{calls++;return {ok:true,hora:'09:00'};},aviso:()=>{},cargarFichajes:()=>new Promise(r=>{release=r;started();})});
 vm.runInContext(codigo,ctx);
 const p=ctx.fichar('entrada');await ready;
 await ctx.fichar('entrada');assert.equal(calls,1);assert.equal(ctx.fichajeEnCurso,true);
 release();await p;assert.equal(ctx.fichajeEnCurso,false);
 await ctx.fichar('invalido');assert.equal(calls,1);
});

// ── Operaciones de agenda sin duplicados ──
function operacionesContext({rpc,contrato=2,cargar=async()=>{}}={}){
 const $=elementos(),registro={errores:[],login:[],cargas:0,avisos:[]};
 const ctx=vm.createContext({crypto:globalThis.crypto,operacionAgenda:false,sesion:{},generacionSesion:1,datos:{contrato},$,rpc,
  cargar:async(...a)=>{registro.cargas++;return cargar(...a);},mostrarLogin:m=>registro.login.push(m),aviso:m=>registro.avisos.push(m),textoError:e=>'error:'+(e?.status||'red')});
 vm.runInContext(CLASES+';'+bloque('function nuevaSolicitud()','// ── Nueva cita ──')+';globalThis.api={enviarOperacion,get incierta(){return operacionIncierta;},set incierta(v){operacionIncierta=v;},SinSesion,OperacionObsoleta};',ctx);
 const otros=[{disabled:false},{disabled:false}];
 const boton={disabled:false,textContent:'Guardar',isConnected:true};boton.closest=()=>({querySelectorAll:()=>[...otros,boton]});
 const exitos=[],rechazos=[];let construcciones=0;
 const envio={funcion:'equipo_crear',pendiente:null};
 const enviar=()=>ctx.api.enviarOperacion(envio,()=>{construcciones++;return {p_fecha:'2026-12-20',p_hora:'10:00'};},
  {boton,textoBoton:'Guardar',error:m=>registro.errores.push(m),alExito:async(r,a)=>exitos.push([r,a]),alRechazo:()=>rechazos.push(1)});
 return {ctx,api:ctx.api,boton,otros,envio,enviar,exitos,rechazos,registro,get construcciones(){return construcciones;}};
}
const ultimoError=t=>t.registro.errores.filter(Boolean).at(-1)||'';
test('Doble pulsación envía una sola operación',async()=>{
 let n=0,soltar;const t=operacionesContext({rpc:()=>{n++;return new Promise(r=>soltar=r);}});
 const p=t.enviar();await t.enviar();await t.enviar();assert.equal(n,1);assert.equal(t.boton.disabled,true);
 soltar({ok:true});await p;assert.equal(t.exitos.length,1);assert.equal(t.boton.disabled,false);assert.equal(t.ctx.operacionAgenda,false);
});
test('Contrato 2 añade solicitud única; servidor antiguo no la recibe',async()=>{
 const enviados=[];const t=operacionesContext({rpc:async(f,a)=>{enviados.push(a);return {ok:true};}});
 await t.enviar();t.envio.pendiente=null;await t.enviar();
 assert.match(enviados[0].p_solicitud,/^[0-9a-f-]{36}$/);assert.notEqual(enviados[0].p_solicitud,enviados[1].p_solicitud);
 const viejos=[];const t2=operacionesContext({contrato:1,rpc:async(f,a)=>{viejos.push(a);return {ok:true};}});
 await t2.enviar();assert.ok(!('p_solicitud' in viejos[0]));
});
test('Respuesta perdida: comprueba, bloquea el formulario y reintenta con la misma solicitud',async()=>{
 const escrituras=[];let caida=true;
 const t=operacionesContext({rpc:async(f,a)=>{if(f==='equipo_operaciones')return [];escrituras.push(a);if(caida)throw new TypeError('Failed to fetch');return {ok:true,hora:'10:00',fin:'10:30'};}});
 await t.enviar();
 assert.equal(t.exitos.length,0);assert.equal(t.boton.textContent,'Reintentar');assert.equal(t.boton.disabled,false);
 assert.ok(t.otros.every(o=>o.disabled),'el formulario queda bloqueado');assert.match(ultimoError(t),/no se duplicará/);
 assert.ok(t.api.incierta);
 caida=false;await t.enviar();
 assert.equal(escrituras.length,2);assert.equal(escrituras[0].p_solicitud,escrituras[1].p_solicitud);assert.deepEqual({...escrituras[0]},{...escrituras[1]});
 assert.equal(t.construcciones,1,'el reintento no relee el formulario');assert.equal(t.exitos.length,1);assert.equal(t.api.incierta,null);
 assert.ok(t.otros.every(o=>!o.disabled));
});
test('Respuesta perdida pero el servidor la guardó: no se repite',async()=>{
 const escrituras=[];
 const t=operacionesContext({rpc:async(f,a)=>{if(f==='equipo_operaciones')return [{solicitud:escrituras[0].p_solicitud}];escrituras.push(a);throw Object.assign(Error('gateway'),{status:504});}});
 await t.enviar();
 assert.equal(escrituras.length,1);assert.equal(t.exitos.length,1);assert.equal(t.exitos[0][0].comprobada,true);assert.equal(t.api.incierta,null);
});
test('Sin confirmación posible (sin red también para comprobar): no se da por guardada',async()=>{
 const t=operacionesContext({rpc:async()=>{throw new TypeError('offline');}});
 await t.enviar();
 assert.equal(t.exitos.length,0);assert.equal(t.boton.textContent,'Reintentar');assert.match(ultimoError(t),/No se ha podido confirmar/);
});
test('Servidor antiguo: resultado incierto bloquea el reenvío',async()=>{
 const t=operacionesContext({contrato:1,rpc:async()=>{throw new TypeError('offline');}});
 await t.enviar();
 assert.equal(t.boton.disabled,true);assert.equal(t.registro.cargas,1);assert.match(ultimoError(t),/comprueba la agenda/);
});
test('Respuesta tardía tras cambio de sesión se ignora',async()=>{
 let soltar;const t=operacionesContext({rpc:()=>new Promise(r=>soltar=r)});
 const p=t.enviar();t.ctx.generacionSesion=2;soltar({ok:true});await p;
 assert.equal(t.exitos.length,0);assert.deepEqual(t.registro.errores.filter(Boolean),[]);assert.equal(t.ctx.operacionAgenda,false);
});
test('Respuesta tardía con la ventana cerrada se ignora',async()=>{
 let soltar;const t=operacionesContext({rpc:()=>new Promise(r=>soltar=r)});
 const p=t.enviar();t.boton.isConnected=false;soltar({ok:true});await p;assert.equal(t.exitos.length,0);
});
test('Rechazo de validación: muestra el motivo y la siguiente vez es otra solicitud',async()=>{
 const enviados=[];const t=operacionesContext({rpc:async(f,a)=>{enviados.push(a);return {ok:false,error:'Ana ya tiene otra cita a esa hora.'};}});
 await t.enviar();assert.equal(ultimoError(t),'Ana ya tiene otra cita a esa hora.');assert.equal(t.rechazos.length,1);assert.equal(t.envio.pendiente,null);
 await t.enviar();assert.notEqual(enviados[0].p_solicitud,enviados[1].p_solicitud);
});
test('Error 4xx y sesión caducada: no ejecutadas, sin comprobación ni bloqueo',async()=>{
 let consultas=0;const t=operacionesContext({rpc:async f=>{if(f==='equipo_operaciones')consultas++;throw Object.assign(Error('x'),{status:403});}});
 await t.enviar();assert.equal(consultas,0);assert.equal(t.boton.disabled,false);assert.equal(t.boton.textContent,'Guardar');
 const t2=operacionesContext({rpc:async()=>{throw new t2.api.SinSesion();}});
 await t2.enviar();assert.equal(t2.registro.login.length,1);assert.equal(t2.api.incierta,null);
});

// ── Estados de sincronización, avisos e historial ──
// Token ficticio (sin firma válida): solo lleva el «sub» de la cuenta, como el de Supabase
const tokenDe=sub=>'x.'+Buffer.from(JSON.stringify({sub})).toString('base64url')+'.x';
function estadosContext({yo={trabajadora_id:1},almacen=memoria(),agendaError=false,cuenta='00000000-0000-4000-8000-0000000000a1'}={}){
 const $=elementos(),avisos=[];
 const ctx=vm.createContext({$,yo,agendaError,operacionIncierta:null,sesion:{access_token:tokenDe(cuenta)},atob,leer:almacen.leer,escribir:almacen.escribir,aviso:m=>avisos.push(m),pintarHistorial:()=>{},
  fmt:(s,o)=>new Date(s+'T12:00:00').toLocaleDateString('es-ES',o),horaDe:d=>d.toLocaleTimeString('es-ES',{hour:'2-digit',minute:'2-digit'})});
 vm.runInContext(ESC+';'+bloque('const ESTADOS_SYNC = {','const TITULO_HISTORIAL')+';globalThis.api={estadoOperacion,requiereRevision,recibirResultados,avisarResultados,pintarResultadosEquipo,htmlOperacion,ESTADOS_SYNC,get operaciones(){return operaciones;}};',ctx);
 return {ctx,api:ctx.api,$,avisos,almacen};
}
test('Estados: los cinco explícitos y nunca «rechazada» sin decirlo el servidor',()=>{
 const {api}=estadosContext();
 for(const e of ['pendiente','sincronizada','conflicto','rechazada','indeterminada'])assert.equal(api.estadoOperacion({estado:e,aplicado:true}),e);
 assert.equal(api.estadoOperacion({aplicado:false}),'pendiente');
 assert.equal(api.estadoOperacion({aplicado:true,rechazado:true}),'indeterminada');
 assert.equal(api.estadoOperacion({aplicado:true,resultado:'Solapa'}),'indeterminada');
 assert.equal(api.estadoOperacion({estado:'borrada',aplicado:true}),'indeterminada');
 assert.equal(api.estadoOperacion(null),'indeterminada');
 assert.equal(api.requiereRevision({estado:'conflicto'}),true);assert.equal(api.requiereRevision({estado:'indeterminada'}),true);
 assert.equal(api.requiereRevision({estado:'rechazada'}),false);assert.equal(api.requiereRevision({estado:'sincronizada'}),false);
 assert.notEqual(api.ESTADOS_SYNC.conflicto.texto,api.ESTADOS_SYNC.rechazada.texto);
});
test('Compatibilidad PR #12: conservada_conflicto es conflicto (un solo sistema) y nunca se muestra como rechazada',()=>{
 const {api}=estadosContext();
 assert.equal(api.estadoOperacion({estado:'conservada_conflicto',aplicado:true}),'conflicto');
 assert.equal(api.estadoOperacion({aplicado:true,conservada:true,rechazado:true}),'conflicto');
 assert.equal(api.estadoOperacion({estado:'sincronizada',aplicado:false}),'pendiente','un error temporal o sin aplicar sigue pendiente');
 assert.ok(!('conservada_conflicto' in api.ESTADOS_SYNC),'no hay un segundo vocabulario');
 const h=api.htmlOperacion({tipo:'crear',estado:'conservada_conflicto',aplicado:true});
 assert.match(h,/etq-conflicto/);assert.doesNotMatch(h,/Rechazada/);
});
test('W3: «No se ha podido comprobar la cita en el salón…» se muestra como conflicto, nunca sincronizada ni rechazada',()=>{
 const {api}=estadosContext();
 const msg='No se ha podido comprobar la cita en el salón: no se ha cambiado nada y el salón lo revisará.';
 for(const tipo of ['mover','cancelar','confirmar']){
  const r={tipo,estado:'conflicto',aplicado:true,conservada:true,rechazado:false,mensaje:msg};
  assert.equal(api.estadoOperacion(r),'conflicto');
  const h=api.htmlOperacion(r);
  assert.match(h,/Guardada con conflicto/);assert.match(h,/no se ha cambiado nada/);assert.doesNotMatch(h,/>Rechazada<|>Sincronizada</);
 }
});
test('Identidad de la cita: mover/cancelar envían cita_uid solo si el servidor lo admite; «cita_cambiada» bloquea y recarga',()=>{
 const A=app.replace(/\r\n/g,'\n'),i=A.indexOf('function conIdentidadCita('),src=A.slice(i,A.indexOf('\n}\n',i)+2);
 const probar=(datos,c)=>{const ctx=vm.createContext({datos,contratoServidor:()=>Number(datos?.contrato)||1});vm.runInContext(src+';globalThis.f=conIdentidadCita;',ctx);return ctx.f({p_cita_id:500},c);};
 assert.deepEqual(probar({contrato:2,protege_cita:true},{cita_uid:'u-500'}),{p_cita_id:500,p_cita_uid:'u-500'});
 assert.deepEqual(probar({contrato:2,protege_cita:true},{}),{p_cita_id:500,p_cita_uid:null},'agenda sin identidad: el servidor decide (no se arriesga)');
 assert.deepEqual(probar({contrato:2,protege_cita:false},{cita_uid:'u-500'}),{p_cita_id:500},'sin permiso para la firma protegida: firma anterior (D4)');
 assert.deepEqual(probar({contrato:1},{cita_uid:'u-500'}),{p_cita_id:500});
 assert.match(app,/conIdentidadCita\(\{ p_cita_id: c\.cita_id, p_trabajadora_id/);assert.match(app,/conIdentidadCita\(\{ p_cita_id: c\.cita_id, p_motivo/);
 const e=app.slice(app.indexOf('async function enviarOperacion('),app.indexOf('const mostrarErrorEn'));
 assert.match(e,/r\?\.codigo === 'cita_cambiada'[\s\S]{0,400}final = 'bloqueado'; await cargar\(true\)/);
});
test('Cerrar sesión borra los datos de la cuenta anterior (memoria, pantalla y avisos guardados)',()=>{
 const A=app.replace(/\r\n/g,'\n'),i=A.indexOf('async function salir('),fin=A.indexOf('\n}\n',i);assert.ok(i>=0&&fin>i,'salir() localizada');const cuerpo=A.slice(i,fin);
 for(const x of ['olvidarSesion()','datos = null','yo = null','operaciones = null','operacionIncierta = null','resumenAvisos = null','fichajes = []',"$('contenido').innerHTML = ''","$('resultadosEquipo').textContent = ''",'escribir(LS_AVISOS_SYNC, null)','escribir(LS_ACTIVIDAD, null)'])
  assert.ok(cuerpo.includes(x),'salir() debe incluir '+x);
});
test('Mover en conflicto o rechazado: muestra la propuesta y dónde sigue la cita original, escapado',()=>{
 const {api}=estadosContext();
 const h=api.htmlOperacion({tipo:'mover',estado:'conflicto',aplicado:true,fecha:'2026-12-21',hora:'12:00',cita_actual:{fecha:'2026-12-21',hora:'10:00<b>',estado:'pendiente'}});
 assert.match(h,/Nueva hora propuesta: .*12:00/);assert.match(h,/sigue en la agenda del salón: .*10:00&lt;b&gt;/);
 const r=api.htmlOperacion({tipo:'crear',estado:'rechazada',aplicado:true,cita_actual:null});
 assert.doesNotMatch(r,/sigue en la agenda/);
 assert.match(api.htmlOperacion({tipo:'cancelar',estado:'rechazada',aplicado:true,cita_actual:{estado:'pendiente',hora:'10:00'}}),/sigue en la agenda/);
});
test('Estados del cliente coinciden con los del servidor',()=>{
 const {api}=estadosContext();
 for(const e of ['sincronizada','conflicto','rechazada','indeterminada']){assert.ok(migracion.includes(`'${e}'`),e);assert.ok(api.ESTADOS_SYNC[e],e);}
 for(const f of ['equipo_crear','equipo_mover','equipo_cancelar'])assert.match(migracion,new RegExp('function public\\.'+f+'\\([^)]*p_solicitud uuid\\)'),f);
 assert.match(migracion,/'contrato', 2/);assert.match(migracion,/'resultados', public\.equipo_operaciones/);
});
test('Resumen de resultados: textos, escape y servidor sin contrato',()=>{
 const t=estadosContext();
 t.api.pintarResultadosEquipo([{tipo:'crear',fecha:'2026-12-10',estado:'pendiente',aplicado:false},{tipo:'mover',estado:'sincronizada'},{tipo:'<img src=x onerror=alert(1)>',estado:'conflicto',revisar:true}]);
 const h=t.$('resultadosEquipo').innerHTML;
 assert.match(h,/Pendiente de sincronización/);assert.match(h,/Sincronizada/);assert.match(h,/Guardada con conflicto/);assert.match(h,/1 operación necesita revisión/);
 assert.ok(!h.includes('<img'));assert.match(h,/data-historial/);
 t.api.pintarResultadosEquipo(undefined);assert.match(t.$('resultadosEquipo').textContent,/no disponible/);
 const t2=estadosContext({agendaError:true});t2.api.pintarResultadosEquipo(undefined);assert.match(t2.$('resultadosEquipo').textContent,/No se han podido comprobar/);
});
test('Historial escapa todos los datos y no muestra textos técnicos',()=>{
 const {api}=estadosContext();
 const h=api.htmlOperacion({tipo:'crear',estado:'rechazada',creado:'2026-12-11T09:30:00Z',fecha:'2026-12-20',hora:'<b>10:00</b>',clienta:'<script>x</script>',mensaje:'"><img src=x onerror=alert(1)>',autor:'<i>Ana</i>'});
 assert.ok(!/<script|<img|<b>|<i>/.test(h));assert.match(h,/Rechazada/);assert.match(h,/Nota del salón/);
 const c=api.htmlOperacion({tipo:'crear',estado:'conflicto',revisar:true});assert.match(c,/Necesita revisión del salón/);assert.match(c,/se ha conservado/i);
 const r=api.htmlOperacion({tipo:'mover',estado:'rechazada'});assert.ok(!/revisión/.test(r));
});
test('Avisos de conflicto: uno por operación, también tras recargar, y separados por cuenta',()=>{
 const almacen=memoria();
 const lista=[{id:'a',estado:'conflicto'},{id:'b',estado:'rechazada'},{id:'c',estado:'sincronizada'},{id:'d',estado:'pendiente',aplicado:false},{id:'e',estado:'indeterminada'}];
 const t=estadosContext({almacen});
 const primero=t.api.avisarResultados(lista);
 assert.match(primero,/1 operación guardada con conflicto/);assert.match(primero,/1 operación rechazada/);assert.match(primero,/sin confirmar/);
 assert.equal(t.api.avisarResultados(lista),'');
 assert.equal(estadosContext({almacen}).api.avisarResultados(lista),'','tras recargar no se repite');
 assert.match(estadosContext({almacen,cuenta:'00000000-0000-4000-8000-0000000000b2'}).api.avisarResultados(lista),/conflicto/,'otra cuenta recibe sus propios avisos');
 // W4: la clave es la cuenta, no el número de ficha (que puede cambiar o reutilizarse)
 assert.equal(estadosContext({almacen,yo:{trabajadora_id:7}}).api.avisarResultados(lista),'','misma cuenta con otro número: no se repite');
 assert.match(estadosContext({almacen,yo:{trabajadora_id:1},cuenta:'00000000-0000-4000-8000-0000000000c3'}).api.avisarResultados(lista),/conflicto/,'otra cuenta con el número reutilizado no hereda lo visto');
 assert.ok(!/trabajadora_id/.test(app.slice(app.indexOf('function avisarResultados('),app.indexOf('function avisarResultados(')+400)),'avisarResultados no usa el número de la trabajadora');
 assert.match(t.api.avisarResultados([{id:'a',estado:'rechazada'}]),/rechazada/,'un cambio de estado sí avisa');
 assert.ok(!JSON.stringify([...almacen.datos.values()]).match(/Ana|600|cita/i),'solo se guardan identificadores');
});
test('Un recordatorio no tapa un aviso de conflicto visible',()=>{
 const t={hidden:true,textContent:''};const ctx=vm.createContext({$:()=>t,setTimeout:()=>1,clearTimeout:()=>{}});
 vm.runInContext(bloque('function aviso(texto','// ══'),ctx);
 assert.equal(ctx.aviso('1 operación guardada con conflicto',8000,1),true);
 assert.equal(ctx.aviso('Recuerda revisar tu fichaje de entrada.'),false);assert.match(t.textContent,/conflicto/);
 t.hidden=true;assert.equal(ctx.aviso('Recuerda revisar tu fichaje de entrada.'),true);
});
test('Resultados resuelven una operación sin confirmar',()=>{
 const t=estadosContext();t.ctx.operacionIncierta={solicitud:'s-1'};
 t.api.recibirResultados([{id:'x',solicitud:'s-1',estado:'pendiente',aplicado:false}]);
 assert.equal(t.ctx.operacionIncierta,null);assert.match(t.avisos.at(-1),/sí consta/);
 t.api.recibirResultados(undefined);assert.equal(t.api.operaciones,null);
});

// ── Recuperación ante cortes ──
function agendaContext(rpc){
 const $=elementos();
 const ctx=vm.createContext({vista:{fecha:'2026-12-07'},lunesDe:x=>x,masDias:x=>x,versionCargaAgenda:0,yo:{},sesion:{},semanaCargada:'',datos:null,agendaError:false,agendaErrorTexto:'',datosDescargados:0,operaciones:null,
  $,rpc,detectarCambiosAgenda:()=>{},recibirResultados:()=>{},pintarResultadosEquipo:()=>{},pintar:()=>{},mostrarLogin:()=>{},textoError:()=>'Sin conexión',navigator:{onLine:true},Date});
 vm.runInContext(CLASES+';'+ESC+';'+estadoSync()+';'+bloque('async function cargar(forzar','// ═'),ctx);return ctx;
}
test('Agenda descarta respuesta de semana anterior',async()=>{
 const pending=[];const ctx=agendaContext(()=>new Promise(r=>pending.push(r)));
 const old=ctx.cargar(true);ctx.vista.fecha='2026-12-14';const current=ctx.cargar(true);
 pending[1]({citas:[2]});await current;pending[0]({citas:[1]});await old;
 assert.equal(ctx.semanaCargada,'2026-12-14');assert.equal(ctx.datos.citas[0],2);
});
test('Fallo de red conserva la agenda pero la marca como no actualizada',async()=>{
 let fallar=false;const ctx=agendaContext(async()=>{if(fallar)throw new TypeError('offline');return {citas:[1]};});
 await ctx.cargar(true);const descarga=ctx.datosDescargados;assert.ok(descarga>0);assert.equal(ctx.agendaError,false);
 fallar=true;await ctx.cargar(true);
 assert.equal(ctx.agendaError,true);assert.deepEqual(ctx.datos.citas,[1]);assert.equal(ctx.datosDescargados,descarga);assert.match(ctx.$('estadoSync').innerHTML,/No se pudo actualizar/);
 fallar=false;await ctx.cargar(true);assert.equal(ctx.agendaError,false);
});
function pieContext(extra){const $=elementos();const ctx=vm.createContext({$,navigator:{onLine:true},agendaError:false,agendaErrorTexto:'',datos:{publicada:new Date().toISOString()},datosDescargados:Date.now(),horaDe:d=>d.toTimeString().slice(0,5),agendaDesactualizada:()=>false,Date,...extra});vm.runInContext(ESC+';'+estadoSync()+';'+bloque('function pintarPie()','// ═'),ctx);return ctx;}
test('Pie nunca dice «al día» con error o sin conexión',()=>{
 const ok=pieContext({});ok.pintarPie();assert.match(ok.$('pie').innerHTML,/Agenda al día/);
 for(const extra of [{agendaError:true,agendaErrorTexto:'No se pudo conectar'},{navigator:{onLine:false}}]){
  const c=pieContext(extra);c.pintarPie();const h=c.$('pie').innerHTML;assert.ok(!/al día ·/.test(h));assert.match(h,/puede no estar al día/);
 }
 const sin=pieContext({agendaError:true,datos:null});sin.pintarPie();assert.match(sin.$('pie').innerHTML,/No hay agenda descargada/);
});
test('Publicación de escritorio caducada se detecta',()=>{
 const ctx=vm.createContext({Date,datos:{publicada:new Date(Date.now()-16*60000).toISOString()}});
 vm.runInContext(bloque('function agendaDesactualizada()','function proximaCitaPropia'),ctx);assert.equal(ctx.agendaDesactualizada(),true);
 ctx.datos.publicada=new Date().toISOString();assert.equal(ctx.agendaDesactualizada(),false);
 ctx.datos.publicada=null;assert.equal(ctx.agendaDesactualizada(),true);
});
test('Sin conexión no se consulta y al volver se reintenta el arranque',()=>{
 const codigo=bloque('function ponerAlDia()','document.addEventListener(\'visibilitychange\', ponerAlDia)');
 const llamadas=[];const base={document:{hidden:false},navigator:{onLine:false},hojaAbierta:null,operacionAgenda:false,sesion:{},yo:{},arrancando:false,$:()=>({hidden:true}),
  reintentarArranque:()=>llamadas.push('arranque'),comprobarInactividad:()=>false,ultimoEstadoFichaje:Date.now(),vista:{tab:'agenda'},cargar:()=>llamadas.push('cargar'),cargarEstadoFichaje:()=>llamadas.push('fichaje'),Date};
 const ctx=vm.createContext({...base});vm.runInContext(codigo,ctx);ctx.ponerAlDia();assert.deepEqual(llamadas,[]);
 ctx.navigator.onLine=true;ctx.ponerAlDia();assert.deepEqual(llamadas,['cargar'],'el fichaje se consulta como mucho cada 5 minutos');
 llamadas.length=0;const c2=vm.createContext({...base,navigator:{onLine:true},yo:null,$:()=>({hidden:false})});vm.runInContext(codigo,c2);c2.ponerAlDia();assert.deepEqual(llamadas,['arranque']);
});

// ── Cambio de cuenta y cierre de sesión ──
test('Cerrar sesión borra de la interfaz los datos de la cuenta anterior',()=>{
 const $=elementos();
 const ctx=vm.createContext({$,jornadaInicio:{},resumenAvisos:{},recordatoriosVistos:new Set(['x']),agendaError:true,datosDescargados:1,operaciones:[{id:1}],operacionesHora:1,operacionIncierta:{solicitud:'s'},ultimoEstadoFichaje:1,
  datos:{citas:[{cliente_nombre:'Ficticia'}]},semanaCargada:'2026-12-07',servicios:[1],yo:{trabajadora_id:1},cerrarHoja:()=>{ctx.hojaCerrada=true;},fichajes:[1],versionCargaAgenda:0,versionCargaFichajes:0,mesFichajes:'',mesFichajesCargado:'x',hoy:()=>'2026-12-11'});
 for(const id of ['contenido','vistaFichar','proximasInicio','nombrePerfil','resultadosEquipo','hola','chips','pie'])$(id).textContent='Ficticia 600000000';
 $('buscarCita').value='Ficticia';
 vm.runInContext(bloque('function mostrarLogin(','const mensajeInicio'),ctx);ctx.mostrarLogin();
 for(const k of ['datos','yo','servicios','operaciones','operacionIncierta','resumenAvisos','jornadaInicio'])assert.equal(ctx[k],null,k);
 assert.equal(ctx.recordatoriosVistos.size,0);assert.equal(ctx.fichajes.length,0);assert.equal(ctx.hojaCerrada,true);assert.equal(ctx.versionCargaAgenda,1);
 for(const id of ['contenido','vistaFichar','proximasInicio','nombrePerfil','resultadosEquipo','hola','chips','pie','buscarCita'])assert.ok(!JSON.stringify($(id)).includes('Ficticia'),id);
});

test('Inactividad: se cumple también tras reabrir la app',()=>{
 const almacen=memoria();const ctx=vm.createContext({leer:almacen.leer,escribir:almacen.escribir,Date,Number,$:()=>({addEventListener(){},value:''}),document:{addEventListener(){}},sesion:{},yo:null,salir:()=>{}});
 vm.runInContext(bloque("const LS_ACTIVIDAD='equipo_actividad';",'function comprobarInactividad')+';globalThis.api={marcarActividad,sesionInactiva};',ctx);
 assert.equal(ctx.api.sesionInactiva(),true,'sin marca guardada se pide entrar');
 ctx.api.marcarActividad();assert.equal(ctx.api.sesionInactiva(),false);
 almacen.escribir('equipo_actividad',Date.now()-16*60000);assert.equal(ctx.api.sesionInactiva(),true);
 almacen.escribir('equipo_bloqueo',30);assert.equal(ctx.api.sesionInactiva(),false);
});

// ── Seguridad ──
test('CSP limita conexiones y scripts',()=>{
 const csp=(html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)||[])[1];assert.ok(csp,'falta la CSP');
 assert.match(csp,/connect-src 'self' https:\/\/jazzbriexlsmmotuxzit\.supabase\.co;/);assert.match(csp,/object-src 'none'/);assert.match(csp,/base-uri 'none'/);
 assert.ok(!csp.includes('unsafe-eval'));assert.ok(!/script-src[^;]*https?:/.test(csp),'sin scripts externos');
 assert.match(csp,/script-src 'self';/);assert.ok(!/script-src[^;]*unsafe-inline/.test(csp),'scripts en línea prohibidos');
});
test('Sin scripts en línea y app.js versionado igual en la página y en la caché',()=>{
 assert.equal(scripts.length,1,'no debe quedar ningún <script> con código en index.html');
 const src=(html.match(/<script src="(app\.js\?v=[^"]+)"><\/script>/)||[])[1];assert.ok(src,'falta <script src="app.js?v=…">');
 assert.ok(sw.includes(`'./${src}'`),'sw.js debe precachear '+src);
 assert.ok(!/javascript:/i.test(html+app),'sin URL javascript:');
});
test('Sin credenciales secretas ni manejadores en línea',()=>{
 for(const [n,t] of [['index.html',html],['sw.js',sw],['migración',migracion]]){assert.ok(!/service_role|sb_secret_|eyJhbGciOi/.test(t),n);}
 assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(html.split('<script>')[0]),'manejadores de eventos en el HTML');
 assert.ok(!/\beval\(|new Function\(/.test(principal));
});
test('Colores publicados no pueden inyectar estilos',()=>{
 const ctx=vm.createContext({});vm.runInContext(bloque('const colorSeguro','\n')+';globalThis.c=colorSeguro;',ctx);
 assert.equal(ctx.c('#AABBCC'),'#AABBCC');for(const v of ['red;background:url(x)','#fff" onmouseover="x','expression(1)',null])assert.equal(ctx.c(v),'#B8827F');
});
test('Teléfono enmascarado por el servidor se muestra sin enlace para llamar',()=>{
 const ctx=vm.createContext({});vm.runInContext(bloque('const telefonoLlamable','\n')+';globalThis.t=telefonoLlamable;',ctx);
 assert.equal(ctx.t('+34 600 000 111'),true);assert.equal(ctx.t('••• ••• 222'),false);assert.equal(ctx.t(''),false);
 assert.match(bloque('function tarjetaCita(','function pintarSemana'),/telefonoLlamable\(tel\) \? `<a class="tel" href="tel:/);
});
test('Horas del servidor no pueden inyectar HTML',()=>{
 const ctx=vm.createContext({});vm.runInContext(bloque('const hm =','\n')+'\n;globalThis.hm=hm;',ctx);   // salto: la línea acaba en un comentario (con LF no hay \r que lo cierre)
 assert.equal(ctx.hm('10:30:00'),'10:30');assert.equal(ctx.hm('<img '),'');assert.equal(ctx.hm(null),'');
});
test('Datos del servidor siempre escapados en las plantillas nuevas',()=>{
 const codigo=bloque('function pintarResultadosEquipo(','const TITULO_HISTORIAL');
 for(const campo of ['r.mensaje','r.autor','r.clienta','r.hora'])for(const m of codigo.matchAll(new RegExp('\\$\\{[^}]*'+campo.replace('.','\\??\\.')+'[^}]*\\}','g')))assert.match(m[0],/esc\(/,m[0]);
});

test('Bonos y ciclos de varias sesiones excluidos como en el escritorio (EsBono)',()=>{
 const ctx=vm.createContext({});vm.runInContext(bloque('function esBonoServicio(s)','async function cargarServicios()')+';globalThis.b=esBonoServicio;',ctx);
 for(const n of ['Bono','Bono 5 sesiones axilas','Bonos regalo','Ciclo láser axilas','Ciclos láser piernas','Láser axilas 6 sesiones','Pack 3 sesiones cejas','Tratamiento 10 sesiones'])
  assert.equal(ctx.b({nombre:n,seccion:'Depilación'}),true,n);
 assert.equal(ctx.b({nombre:'Corte',seccion:'Bonos'}),true,'sección Bonos');
 for(const n of ['Axilas','Ciclón de color','Bonobo','1 sesión de prueba','Sesiones de fotos','Diseño cejas henna'])
  assert.equal(ctx.b({nombre:n,seccion:'Depilación'}),false,n);
});
test('Perfil distingue descarga, publicación del salón y estado de la agenda',()=>{
 const ctx=vm.createContext({Date});vm.runInContext(bloque('function lineasEstadoSync(','// Cuándo envió datos')+';globalThis.L=lineasEstadoSync;',ctx);
 const ahora=Date.parse('2026-12-18T10:00:00Z'),min=m=>ahora-m*60000;
 const al=ctx.L({descargada:min(1),publicada:new Date(min(2)).toISOString(),error:false,enLinea:true,ahora});
 assert.equal(al.length,3);assert.match(al[0],/^Última descarga en este móvil: /);assert.match(al[1],/^Última publicación del ordenador del salón: /);assert.equal(al[2],'Estado de la agenda: Al día.');
 assert.notEqual(al[0].split(': ')[1],al[1].split(': ')[1],'descarga y publicación son datos distintos');
 const vieja=ctx.L({descargada:min(1),publicada:new Date(min(20)).toISOString(),error:false,enLinea:true,ahora});
 assert.match(vieja[2],/Posiblemente desactualizada/);assert.match(vieja[0],/descarga/);
 assert.match(ctx.L({descargada:min(1),publicada:new Date(min(2)).toISOString(),error:true,enLinea:true,ahora})[2],/No se pudo actualizar/);
 assert.match(ctx.L({descargada:min(1),publicada:new Date(min(2)).toISOString(),error:false,enLinea:false,ahora})[2],/Sin conexión/);
 const sin=ctx.L({descargada:0,publicada:null,error:false,enLinea:true,ahora});assert.match(sin[0],/ninguna en esta sesión/);assert.match(sin[1],/sin datos/);
 assert.match(ctx.L({descargada:min(1),publicada:null,error:false,enLinea:true,ahora})[2],/todavía no ha enviado/);
 assert.ok(!/Agenda actualizada:/.test(app),'ya no se usa el texto ambiguo «Agenda actualizada»');
});
test('Controles de Perfil con objetivo táctil mínimo de 44 px',()=>{
 assert.match(html,/\.ajuste-fila select\s*\{\s*min-height:\s*44px;?\s*\}/);
 assert.match(html,/#vistaPerfil details > summary\s*\{[^}]*min-height:\s*44px/);
});