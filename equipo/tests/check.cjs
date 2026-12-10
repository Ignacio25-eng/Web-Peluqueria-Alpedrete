const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),test=require('node:test');
const html=fs.readFileSync('equipo/index.html','utf8'),sw=fs.readFileSync('equipo/sw.js','utf8');
const scripts=[...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m=>m[1]);
test('JavaScript de Equipo compila',()=>{assert.ok(scripts.length);for(const s of scripts)new vm.Script(s);});
test('Service worker compila',()=>new vm.Script(sw));
test('Identificadores estáticos únicos',()=>{const markup=html.split('<script>')[0];const ids=[...markup.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);assert.equal(ids.length,new Set(ids).size);});
test('Controles principales presentes',()=>{for(const id of ['pantallaApp','pantallaLogin','vistaInicio','vistaAgenda','vistaFichar','vistaPerfil','buscarCita','cambiarClave','avisosCitas','avisosFichaje','bloqueoEquipo'])assert.ok(html.includes('id="'+id+'"'),id);});
test('Cache no intercepta API ni recursos ajenos',()=>{const handlers={};const scope='https://example.test/equipo/';vm.runInNewContext(sw,{URL,Set,self:{registration:{scope},addEventListener:(k,f)=>handlers[k]=f}});for(const url of ['https://db.example.test/rest/v1/rpc/agenda_equipo','https://example.test/otra.html',scope+'index.html?private=1'])handlers.fetch({request:{method:'GET',url},respondWith:()=>assert.fail(url)});handlers.fetch({request:{method:'POST',url:scope},respondWith:()=>assert.fail('POST')});});
