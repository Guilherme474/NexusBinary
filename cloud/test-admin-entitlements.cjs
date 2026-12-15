'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
function extractFunction(source,name){
 const marker='function '+name+'(';
 const start=source.indexOf(marker);
 assert.notEqual(start,-1,name+' exists');
 const brace=source.indexOf('{',start);
 let depth=0,quote='',escape=false;
 for(let i=brace;i<source.length;i++){
  const c=source[i];
  if(quote){if(escape)escape=false;else if(c==='\\\\')escape=true;else if(c===quote)quote='';continue;}
  if(c==='"'||c==="'"||c==='\x60'){quote=c;continue;}
  if(c==='{')depth++;
  else if(c==='}'&&--depth===0)return source.slice(start,i+1);
 }
 throw new Error('Unclosed function '+name);
}
const dash=fs.readFileSync(__dirname+'/admin-dashboard.js','utf8');
const accountSource=fs.readFileSync(__dirname+'/admin-accounts.js','utf8');
const adminSet='const ADMIN_EMAILS=new Set(["guilhermeferreira2819@gmail.com","eguedesdelatorre@gmail.com"]);';
const accessInfo=vm.runInNewContext(adminSet+';'+extractFunction(dash,'accessInfo')+';accessInfo');
const state=vm.runInNewContext(adminSet+';'+extractFunction(accountSource,'state')+';state');
for(const email of ['guilhermeferreira2819@gmail.com','eguedesdelatorre@gmail.com']){
 const a=accessInfo(null,null,email);
 assert.equal(a.status,'ADMIN');assert.equal(a.label,'Administrador');assert.equal(a.plan,'ADMINISTRADOR');assert.equal(a.endsAt,0);
 const b=state(null,null,email);
 assert.equal(b.status,'ADMIN');assert.equal(b.label,'Administrador');assert.equal(b.plan,'ADMINISTRADOR');assert.equal(b.planEndsAt,0);
}
assert.equal(accessInfo(null,null,'cliente@example.com').status,'NO_ACCESS');
assert.equal(state(null,null,'cliente@example.com'),null);
assert(dash.includes('admins:rows.filter(x=>x.status==="ADMIN").length'));
assert(accountSource.includes('(!t&&!s&&!isAdmin)'));
console.log('admin entitlement tests passed');
