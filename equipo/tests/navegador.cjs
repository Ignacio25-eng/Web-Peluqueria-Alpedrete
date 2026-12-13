// Recorrido funcional de equipo/index.html en un navegador simulado (jsdom) contra un Supabase FICTICIO
// en memoria. Datos inventados; sin red. Opcional: necesita jsdom fuera del repositorio.
//   $env:JSDOM_MODULE = 'C:\ruta\node_modules\jsdom'
//   node --test equipo/tests/navegador.cjs
// Sin JSDOM_MODULE las pruebas se OMITEN (no se dan por superadas). No sustituye a la prueba en un
// iPhone o Android reales (Safari/Chrome), que sigue siendo manual.
const fs=require('node:fs'),assert=require('node:assert/strict'),test=require('node:test');
const omitir=process.env.JSDOM_MODULE?false:'Falta JSDOM_MODULE: recorrido en navegador simulado omitido';
const html=fs.readFileSync('equipo/index.html','utf8');
const iso=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const HOY=iso(new Date());

function servidor(){
 const s={modo:{},llamadas:[],cambios:[],tokens:0,
  resultados:[{id:'r-1',solicitud:null,tipo:'crear',creado:new Date().toISOString(),fecha:HOY,hora:'12:00',clienta:'<img src=x onerror=alert(1)>',aplicado:true,estado:'conflicto',mensaje:'Coincide con una ausencia',revisar:true}]};
 const ok=(cuerpo,status=200)=>({ok:status<300,status,text:async()=>cuerpo==null?'':JSON.stringify(cuerpo),json:async()=>cuerpo});
 s.fetch=async(url,op={})=>{
  const u=String(url),cuerpo=op.body?JSON.parse(op.body):{};
  if(u.includes('/auth/v1/token')){
   if(s.modo.refresco==='falla'&&u.includes('refresh_token'))return ok({error_description:'invalid'},400);
   if(u.includes('grant_type=password')&&cuerpo.password!=='clave-ficticia')return ok({error_description:'Invalid login credentials'},400);
   s.tokens++;return ok({access_token:'tok-'+s.tokens,refresh_token:'ref-'+s.tokens,expires_in:3600});
  }
  if(u.includes('/auth/v1/logout'))return ok(null,204);
  const f=u.split('/rpc/')[1];s.llamadas.push(f);
  if(s.modo[f]==='401')return ok({message:'JWT expired'},401);
  if(s.modo[f]==='falla')throw new TypeError('Failed to fetch');
  if(s.modo[f]==='perder-peticion'){s.modo[f]=null;throw new TypeError('Failed to fetch');}
  const registrar=tipo=>{const previa=s.cambios.find(c=>cuerpo.p_solicitud&&c.solicitud===cuerpo.p_solicitud);if(previa)return {ok:true,repetida:true,hora:'10:00',fin:'10:30'};
   s.cambios.push({tipo,solicitud:cuerpo.p_solicitud});s.resultados.unshift({id:'c-'+s.cambios.length,solicitud:cuerpo.p_solicitud,tipo,creado:new Date().toISOString(),fecha:HOY,hora:'10:00',clienta:'Ficticia',aplicado:false,estado:'pendiente'});return {ok:true,hora:'10:00',fin:'10:30'};};
  let r;
  switch(f){
   case 'equipo_yo':r={ok:true,trabajadora_id:1,nombre:'Ana',salon:false};break;
   case 'agenda_equipo':r={contrato:2,publicada:new Date().toISOString(),
     personal:[{id:1,nombre:'Ana',apellido:'',color:'#994668',dias_libres:[],secciones:[]},{id:2,nombre:'Bea',apellido:'',color:'red;x:y',dias_libres:[],secciones:[]}],
     horario:[0,1,2,3,4,5,6].map(dia=>({dia,abierto:true,apertura:'09:00:00',cierre:'23:30:00',tiene_descanso:false})),dias_cerrados:[],ausencias:[],
     citas:[{id:'500',cita_id:500,trabajadora_id:1,fecha:HOY,horas:['23:00:00'],servicio_ids:[1],servicios:'Corte ficticio',cliente_nombre:'Clienta',cliente_apellido:'Ficticia',cliente_telefono:'600000000',estado:'pendiente',origen:'manual',pendiente:false,cambiada_por:null}],
     resultados:s.resultados};break;
   case 'equipo_servicios':r=[{id:1,nombre:'Corte ficticio',seccion:'Peluquería',duracion:30,orden:1}];break;
   case 'equipo_horas_libres':r={horas:['10:00','10:30'],motivo:null};break;
   case 'buscar_clientas':r=[];break;
   case 'equipo_operaciones':r=s.resultados;break;
   case 'mis_fichajes':r=[];break;
   case 'fichar':r={ok:true,id:'f1',tipo:cuerpo.p_tipo,hora:'09:00'};break;
   case 'equipo_crear':r=registrar('crear');break;
   case 'equipo_mover':r=registrar('mover');if(s.modo.equipo_mover==='perder-respuesta'){s.modo.equipo_mover=null;throw new TypeError('Failed to fetch');}break;
   case 'equipo_cancelar':await new Promise(res=>setTimeout(res,30));r=registrar('cancelar');break;
   default:return ok({code:'PGRST202',message:'not found'},404);
  }
  return ok(r);
 };
 return s;
}

function abrir(s,almacen={}){
 const {JSDOM,VirtualConsole,ResourceLoader}=require(process.env.JSDOM_MODULE);
 // app.js se sirve desde el disco; cualquier otra URL (fuentes de Google…) devuelve vacío: sin red
 class CargadorLocal extends ResourceLoader{fetch(url){const u=new URL(url);return Promise.resolve(u.origin==='https://example.test'&&u.pathname==='/equipo/app.js'?fs.readFileSync('equipo/app.js'):Buffer.from(''));}}
 let enLinea=true;const errores=[];
 const consola=new VirtualConsole();consola.on('jsdomError',e=>errores.push(e.message+' '+(e.detail?.stack||e.detail||'')));consola.on('error',(...a)=>errores.push(a.join(' ')));
 const dom=new JSDOM(html,{url:'https://example.test/equipo/',runScripts:'dangerously',resources:new CargadorLocal(),pretendToBeVisual:true,virtualConsole:consola,beforeParse(w){
  for(const [k,v] of Object.entries(almacen))w.localStorage.setItem(k,v);
  w.fetch=s.fetch;w.confirm=()=>true;w.scrollTo=()=>{};
  w.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}});
  Object.defineProperty(w.navigator,'onLine',{configurable:true,get:()=>enLinea});
 }});
 const w=dom.window,$=id=>w.document.getElementById(id);
 const pulsar=el=>{assert.ok(el,'elemento inexistente');el.dispatchEvent(new w.MouseEvent('click',{bubbles:true}));};
 const cambiar=(el,v)=>{if(v!==undefined){if(el.type==='checkbox'||el.type==='radio')el.checked=v;else el.value=v;}el.dispatchEvent(new w.Event(el.tagName==='INPUT'&&el.type!=='checkbox'&&el.type!=='radio'?'input':'change',{bubbles:true}));if(el.tagName==='INPUT'&&el.type!=='checkbox'&&el.type!=='radio')el.dispatchEvent(new w.Event('change',{bubbles:true}));};
 const hasta=async(cond,txt)=>{for(let i=0;i<200;i++){try{if(cond())return;}catch{}await new Promise(r=>setTimeout(r,10));}assert.fail('No se cumple: '+txt+(errores.length?' · errores: '+errores.join(' | '):''));};
 const almacenar=()=>Object.fromEntries(Object.keys(w.localStorage).map(k=>[k,w.localStorage.getItem(k)]));
 return {dom,w,$,pulsar,cambiar,hasta,almacenar,errores,setEnLinea:v=>{enLinea=v;},cerrar:()=>{w.close();assert.deepEqual(errores,[],'errores de JavaScript en la página');}};
}
async function entrar(p){
 await p.hasta(()=>!p.$('pantallaLogin').hidden,'pantalla de entrada');
 p.cambiar(p.$('email'),'ana');p.cambiar(p.$('contrasena'),'clave-ficticia');
 p.$('formLogin').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await p.hasta(()=>!p.$('pantallaApp').hidden,'app abierta');
}

test('Recorrido: entrada, agenda, avisos, crear sin duplicar, mover, cancelar, historial, ajustes y salida',{skip:omitir},async()=>{
 const s=servidor();let p=abrir(s);
 try{
  // Entrada con contraseña errónea y correcta
  await p.hasta(()=>!p.$('pantallaLogin').hidden,'login');
  p.cambiar(p.$('email'),'ana');p.cambiar(p.$('contrasena'),'mal');
  p.$('formLogin').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
  await p.hasta(()=>/no son correctos/.test(p.$('errorLogin').textContent),'error de credenciales');
  await entrar(p);
  assert.equal(p.$('hola').textContent,'Hola, Ana');  // Aviso de conflicto una sola vez
  await p.hasta(()=>/guardada con conflicto/.test(p.$('toast').textContent),'aviso de conflicto');
  // Agenda y color publicado no válido neutralizado
  p.pulsar(p.w.document.querySelector('.tabs [data-tab="agenda"]'));
  await p.hasta(()=>p.$('contenido').querySelector('[data-cita="500"]'),'cita en la agenda');
  assert.ok(!p.$('chips').innerHTML.includes('x:y'));
  // Recarga: el aviso no se repite
  const guardado=p.almacenar();p.cerrar();p=abrir(s,guardado);
  await p.hasta(()=>!p.$('pantallaApp').hidden,'sesión recuperada');
  await p.hasta(()=>s.llamadas.filter(f=>f==='agenda_equipo').length>=2,'agenda recargada');
  await new Promise(r=>setTimeout(r,50));
  assert.ok(!/conflicto/.test(p.$('toast').textContent),'aviso repetido tras recargar');

  // Nueva cita: la primera petición se pierde → Reintentar con la misma solicitud → una sola cita
  p.pulsar(p.w.document.querySelector('.tabs [data-tab="agenda"]'));
  await p.hasta(()=>p.$('contenido').querySelector('[data-cita="500"]'),'agenda');
  p.pulsar(p.$('btnNueva'));
  await p.hasta(()=>p.$('nServicios').querySelector('input[type=checkbox]'),'servicios');
  p.cambiar(p.$('nNombre'),'Ficticia');p.cambiar(p.$('nTelefono'),'600111222');
  p.cambiar(p.$('nServicios').querySelector('input[type=checkbox]'),true);
  await p.hasta(()=>p.$('nHoras').querySelector('[data-hora="10:00"]'),'horas libres');
  p.pulsar(p.$('nHoras').querySelector('[data-hora="10:00"]'));
  s.modo.equipo_crear='perder-peticion';
  p.pulsar(p.$('nGuardar'));
  await p.hasta(()=>p.$('nGuardar').textContent==='Reintentar','botón Reintentar');
  assert.equal(p.$('nNombre').disabled,true);assert.match(p.$('nError').textContent,/no se duplicará/);
  p.pulsar(p.$('nGuardar'));
  await p.hasta(()=>p.$('hoja').hidden,'hoja cerrada tras guardar');
  assert.equal(s.cambios.filter(c=>c.tipo==='crear').length,1);

  // Mover: el servidor guarda pero se pierde la respuesta → se comprueba y no se repite
  await p.hasta(()=>p.$('contenido').querySelector('[data-cita="500"]'),'agenda tras crear');
  p.pulsar(p.$('contenido').querySelector('[data-cita="500"]'));
  p.pulsar(p.$('aMover'));
  await p.hasta(()=>p.$('mHoras').querySelector('[data-hora="10:30"]'),'horas para mover');
  p.pulsar(p.$('mHoras').querySelector('[data-hora="10:30"]'));
  s.modo.equipo_mover='perder-respuesta';
  p.pulsar(p.$('mGuardar'));
  await p.hasta(()=>p.$('hoja').hidden,'hoja cerrada tras comprobar');
  assert.equal(s.cambios.filter(c=>c.tipo==='mover').length,1);

  // Cancelar con triple pulsación → una sola cancelación
  await p.hasta(()=>p.$('contenido').querySelector('[data-cita="500"]'),'agenda tras mover');
  p.pulsar(p.$('contenido').querySelector('[data-cita="500"]'));
  p.pulsar(p.$('aCancelar'));
  p.pulsar(p.$('cSi'));p.pulsar(p.$('cSi'));p.pulsar(p.$('cSi'));
  await p.hasta(()=>p.$('hoja').hidden,'cancelación');
  assert.equal(s.cambios.filter(c=>c.tipo==='cancelar').length,1);

  // Perfil: resumen e historial escapado
  p.pulsar(p.w.document.querySelector('.tabs [data-tab="perfil"]'));
  await p.hasta(()=>p.$('resultadosEquipo').querySelector('[data-historial]'),'resumen de resultados');
  p.pulsar(p.$('resultadosEquipo').querySelector('[data-historial]'));
  await p.hasta(()=>p.$('hojaTitulo').textContent==='Historial de operaciones','historial');
  const hist=p.$('hojaCuerpo');
  assert.ok(!hist.querySelector('img'),'HTML inyectado en el historial');
  assert.match(hist.textContent,/Guardada con conflicto/);assert.match(hist.textContent,/Pendiente de sincronización/);assert.match(hist.textContent,/Necesita revisión del salón/);
  assert.match(hist.textContent,/Solo se muestran tus operaciones/);
  p.pulsar(p.$('btnCerrarHoja'));

  // Ajustes: tema, tamaño de texto
  p.cambiar(p.w.document.querySelector('input[name=tema][value=oscuro]'),true);
  assert.equal(p.w.document.documentElement.dataset.tema,'oscuro');
  p.cambiar(p.$('tamTexto'),'grande');assert.equal(p.w.document.documentElement.style.fontSize,'23px');

  // Fichar
  p.pulsar(p.w.document.querySelector('.tabs [data-tab="fichar"]'));
  await p.hasta(()=>p.$('btnFichar')&&!p.$('btnFichar').disabled,'botón de fichar');
  p.pulsar(p.$('btnFichar'));
  await p.hasta(()=>s.llamadas.includes('fichar'),'fichaje enviado');

  // Corte de red: la agenda se marca como no actualizada
  p.pulsar(p.w.document.querySelector('.tabs [data-tab="agenda"]'));
  s.modo.agenda_equipo='falla';
  p.pulsar(p.$('btnHoy'));p.w.document.querySelector('.tabs [data-tab="perfil"]').click();
  p.pulsar(p.$('syncManual'));
  await p.hasta(()=>/No se pudo actualizar/.test(p.$('estadoSync').textContent),'estado sin actualizar');
  assert.match(p.$('pie').textContent,/puede no estar al día/);
  p.setEnLinea(false);p.w.dispatchEvent(new p.w.Event('offline'));
  assert.match(p.$('pie').textContent,/Sin conexión/);
  p.setEnLinea(true);s.modo.agenda_equipo=null;

  // Cierre de sesión: nada de la cuenta en la interfaz ni en el almacenamiento
  p.pulsar(p.$('salirPerfil'));
  await p.hasta(()=>!p.$('pantallaLogin').hidden,'login tras salir');
  const visible=p.$('pantallaApp').textContent+p.$('hoja').textContent+p.$('toast').textContent;
  assert.ok(!/Ficticia|600000000|Coincide con una ausencia/.test(visible),'datos de la cuenta visibles tras salir');
  const ls=JSON.stringify(p.almacenar());
  assert.ok(!/Ficticia|600|tok-|ref-/.test(ls),'datos o credenciales en localStorage tras salir: '+ls);
 }finally{p.cerrar();}
});

test('Bloqueo por inactividad también tras cerrar y reabrir la app',{skip:omitir},async()=>{
 const s=servidor();
 const sesion=JSON.stringify({access_token:'a',refresh_token:'r',expira:Date.now()+3600000});
 const p=abrir(s,{equipo_sesion:sesion,equipo_bloqueo:'5',equipo_actividad:String(Date.now()-6*60000)});
 try{
  await p.hasta(()=>!p.$('pantallaLogin').hidden,'entrada');
  assert.match(p.$('errorLogin').textContent,/inactividad/);
  assert.ok(!s.llamadas.length,'no se piden datos con la sesión caducada por inactividad');
  assert.ok(!p.w.localStorage.getItem('equipo_sesion'));
 }finally{p.cerrar();}
 const p2=abrir(s,{equipo_sesion:sesion,equipo_bloqueo:'5',equipo_actividad:String(Date.now()-60000)});
 try{await p2.hasta(()=>!p2.$('pantallaApp').hidden,'sesión reciente se conserva');}finally{p2.cerrar();}
});

test('Sesión caducada sin renovación posible vuelve a la entrada',{skip:omitir},async()=>{
 const s=servidor(),p=abrir(s);
 try{
  await entrar(p);
  await p.hasta(()=>s.llamadas.includes('agenda_equipo'),'agenda inicial');
  s.modo.agenda_equipo='401';s.modo.refresco='falla';
  p.pulsar(p.$('syncManual'));
  await p.hasta(()=>!p.$('pantallaLogin').hidden,'vuelve a la entrada');
  assert.match(p.$('errorLogin').textContent,/caducado/);
  assert.ok(!p.w.localStorage.getItem('equipo_sesion'));
 }finally{p.cerrar();}
});
