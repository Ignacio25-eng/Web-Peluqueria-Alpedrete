const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),test=require('node:test');
const html=fs.readFileSync('equipo/index.html','utf8'),sw=fs.readFileSync('equipo/sw.js','utf8');
const scripts=[...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m=>m[1]);
test('JavaScript de Equipo compila',()=>{assert.ok(scripts.length);for(const s of scripts)new vm.Script(s);});
test('Service worker compila',()=>new vm.Script(sw));
test('Identificadores estáticos únicos',()=>{const markup=html.split('<script>')[0];const ids=[...markup.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);assert.equal(ids.length,new Set(ids).size);});
test('Controles principales presentes',()=>{for(const id of ['pantallaApp','pantallaLogin','vistaInicio','vistaAgenda','vistaFichar','vistaPerfil','buscarCita','cambiarClave','avisosCitas','avisosFichaje','bloqueoEquipo'])assert.ok(html.includes('id="'+id+'"'),id);});
test('Cache no intercepta API ni recursos ajenos',()=>{const handlers={};const scope='https://example.test/equipo/';vm.runInNewContext(sw,{URL,Set,self:{registration:{scope},addEventListener:(k,f)=>handlers[k]=f}});for(const url of ['https://db.example.test/rest/v1/rpc/agenda_equipo','https://example.test/otra.html',scope+'index.html?private=1'])handlers.fetch({request:{method:'GET',url},respondWith:()=>assert.fail(url)});handlers.fetch({request:{method:'POST',url:scope},respondWith:()=>assert.fail('POST')});});

function authContext(fetcher){
 const script=scripts.find(s=>s.includes('class SinSesion'));
 const start=script.indexOf('class SinSesion'),end=script.indexOf('async function salir()',start);
 assert.ok(start>=0&&end>start);
 const ctx=vm.createContext({fetch:fetcher,AbortSignal,Date,SUPABASE_URL:'https://example.test',SUPABASE_KEY:'test',LS_SESION:'test_session',leer:()=>({access_token:'old',refresh_token:'refresh',expira:Date.now()+60000}),escribir:()=>{}});
 vm.runInContext(script.slice(start,end)+';globalThis.api={rpc,token,olvidarSesion,get:()=>sesion,set:s=>{sesion=s;}};',ctx);
 return ctx.api;
}
test('Respuesta antigua no invalida sesión nueva',async()=>{
 let resolve,started;const ready=new Promise(r=>started=r);const api=authContext(()=>new Promise(r=>{resolve=r;started();}));
 const p=api.rpc('agenda_equipo');await ready;
 api.olvidarSesion();api.set({access_token:'new',expira:Date.now()+60000});resolve({ok:false,status:401,text:async()=>''});
 await assert.rejects(p,e=>e.constructor.name==='OperacionObsoleta');assert.equal(api.get().access_token,'new');
});
test('Error temporal de servidor no borra sesión',async()=>{
 const api=authContext(async()=>({ok:false,status:503,text:async()=>''}));
 await assert.rejects(api.rpc('agenda_equipo'));assert.equal(api.get().access_token,'old');
});
test('401 de sesión vigente borra credenciales',async()=>{
 const api=authContext(async()=>({ok:false,status:401,text:async()=>''}));
 await assert.rejects(api.rpc('agenda_equipo'),e=>e.constructor.name==='SinSesion');assert.equal(api.get(),null);
});
test('Cache devuelve recurso público guardado si falla la red',async()=>{
 const handlers={},scope='https://example.test/equipo/',saved={kind:'cached'};
 vm.runInNewContext(sw,{URL,Set,self:{registration:{scope},addEventListener:(k,f)=>handlers[k]=f},caches:{open:async()=>({match:async()=>saved})},fetch:async()=>{throw Error('offline')}});
 let result;handlers.fetch({request:{method:'GET',url:scope+'index.html',mode:'navigate'},respondWith:p=>result=p});assert.equal(await result,saved);
});

test('Fichaje mantiene exclusión durante reconciliación',async()=>{
 const script=scripts.find(s=>s.includes('async function fichar(tipo)'));
 const start=script.indexOf('async function fichar(tipo)'),end=script.indexOf('// ═',start);
 let calls=0,release,started;const ready=new Promise(r=>started=r);
 const button={disabled:false,textContent:''};
 const ctx=vm.createContext({fichajeEnCurso:false,sesion:{},yo:{trabajadora_id:1},$:()=>button,rpc:async()=>{calls++;return {ok:true,hora:'09:00'};},aviso:()=>{},cargarFichajes:()=>new Promise(r=>{release=r;started();})});
 vm.runInContext(script.slice(start,end),ctx);
 const p=ctx.fichar('entrada');await ready;
 await ctx.fichar('entrada');assert.equal(calls,1);assert.equal(ctx.fichajeEnCurso,true);
 release();await p;assert.equal(ctx.fichajeEnCurso,false);
 await ctx.fichar('invalido');assert.equal(calls,1);
});
test('Operaciones de agenda bloquean reenvío incierto',()=>{
 const script=scripts.find(s=>s.includes("const botonOperacion=$('nGuardar')"));
 for(const id of ['nGuardar','mGuardar','cSi']){
  const start=script.indexOf("const botonOperacion=$('"+id+"')"),end=script.indexOf('\n  });',start);
  assert.ok(start>=0&&end>start,id);
  const handler=script.slice(start,end);
  assert.match(handler,/resultadoIncierto=true/);
  assert.match(handler,/botonOperacion.disabled=resultadoIncierto/);
 }
});

test('Agenda descarta respuesta de semana anterior',async()=>{
 const script=scripts.find(s=>s.includes('async function cargar(forzar'));
 const start=script.indexOf('async function cargar(forzar'),end=script.indexOf('// ═',start);
 const pending=[];const el={classList:{add(){},remove(){}},textContent:''};
 const ctx=vm.createContext({vista:{fecha:'2026-12-07'},lunesDe:x=>x,masDias:x=>x,versionCargaAgenda:0,yo:{},sesion:{},semanaCargada:'',datos:null,agendaError:false,$:()=>el,rpc:()=>new Promise(r=>pending.push(r)),detectarCambiosAgenda:()=>{},pintarResultadosEquipo:()=>{},pintar:()=>{},Date});
 vm.runInContext(script.slice(start,end),ctx);
 const old=ctx.cargar(true);ctx.vista.fecha='2026-12-14';const current=ctx.cargar(true);
 pending[1]({citas:[2]});await current;pending[0]({citas:[1]});await old;
 assert.equal(ctx.semanaCargada,'2026-12-14');assert.equal(ctx.datos.citas[0],2);
});
test('Publicación de escritorio caducada se detecta',()=>{
 const script=scripts.find(s=>s.includes('function agendaDesactualizada()'));
 const start=script.indexOf('function agendaDesactualizada()'),end=script.indexOf('function proximaCitaPropia',start);
 const ctx=vm.createContext({Date,datos:{publicada:new Date(Date.now()-16*60000).toISOString()}});
 vm.runInContext(script.slice(start,end),ctx);assert.equal(ctx.agendaDesactualizada(),true);
 ctx.datos.publicada=new Date().toISOString();assert.equal(ctx.agendaDesactualizada(),false);
 ctx.datos.publicada=null;assert.equal(ctx.agendaDesactualizada(),true);
});

test('Resultados de sincronización distinguen los tres estados y escapan datos',()=>{
 const script=scripts.find(s=>s.includes('function pintarResultadosEquipo('));
 const start=script.indexOf('function pintarResultadosEquipo('),end=script.indexOf('function detectarCambiosAgenda',start);
 const el={textContent:'',innerHTML:''};const ctx=vm.createContext({$:()=>el,esc:x=>String(x).replace(/</g,'&lt;').replace(/>/g,'&gt;')});
 vm.runInContext(script.slice(start,end),ctx);
 ctx.pintarResultadosEquipo([{tipo:'crear',fecha:'2026-12-10',aplicado:false},{tipo:'mover',aplicado:true,rechazado:false},{tipo:'cancelar',fecha:'<script>',aplicado:true,rechazado:true}]);
 assert.match(el.innerHTML,/Pendiente de sincronización/);assert.match(el.innerHTML,/Sincronizada/);assert.match(el.innerHTML,/Cambio rechazado/);assert.ok(!el.innerHTML.includes('<script>'));
 ctx.pintarResultadosEquipo(undefined);assert.match(el.textContent,/no disponible/);
});
test('Resultados con estado estable: sincronizada, conservada con conflicto, pendiente y rechazada',()=>{
 const script=scripts.find(s=>s.includes('function pintarResultadosEquipo('));
 const start=script.indexOf('function pintarResultadosEquipo('),end=script.indexOf('function detectarCambiosAgenda',start);
 const el={textContent:'',innerHTML:''};const ctx=vm.createContext({$:()=>el,esc:x=>String(x).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')});
 vm.runInContext(script.slice(start,end),ctx);
 const estados=html=>[...html.matchAll(/data-estado="([a-z_]+)"/g)].map(m=>m[1]);
 ctx.pintarResultadosEquipo([
  {tipo:'crear',fecha:'2026-12-20',aplicado:true,estado:'sincronizada',mensaje:''},
  {tipo:'crear',fecha:'2026-12-21',aplicado:true,estado:'conservada_conflicto',conservada:true,rechazado:false,mensaje:'Conservada con conflicto: marcada para revisarla.'},
  {tipo:'mover',fecha:'2026-12-22',aplicado:false,estado:'pendiente'},
  {tipo:'cancelar',fecha:'2026-12-23',aplicado:true,estado:'rechazada',rechazado:true,mensaje:'<img src=x onerror=alert(1)>'}]);
 assert.deepEqual(estados(el.innerHTML),['sincronizada','conservada_conflicto','pendiente','rechazada']);
 assert.match(el.innerHTML,/no se ha perdido/);assert.match(el.innerHTML,/Cambio rechazado/);assert.ok(!el.innerHTML.includes('<img'));
 // Una conservada NUNCA se presenta como rechazada
 assert.ok(!/conservada_conflicto">[^<]*rechazado/i.test(el.innerHTML));
 // Compatibilidad: servidor sin estado (solo aplicado/rechazado) y estado desconocido
 ctx.pintarResultadosEquipo([{tipo:'crear',aplicado:true,rechazado:false},{tipo:'crear',aplicado:true,rechazado:true},{tipo:'crear',aplicado:false},{tipo:'crear',aplicado:true,estado:'otro'},{tipo:'crear',aplicado:true,conservada:true}]);
 assert.deepEqual(estados(el.innerHTML),['sincronizada','rechazada','pendiente','sincronizada','conservada_conflicto']);
 // Un estado final con aplicado=false (dato incoherente) se muestra como pendiente, nunca como sincronizada
 ctx.pintarResultadosEquipo([{tipo:'crear',aplicado:false,estado:'sincronizada'}]);assert.deepEqual(estados(el.innerHTML),['pendiente']);
});
