import {ScopeController} from "../src/client/scope-controller.js";import {SingleFlightSync} from "../src/client/single-flight-sync.js";
const scope=new ScopeController();const $=id=>document.getElementById(id);
function qs(s){return [...document.querySelectorAll(s)]}function params(){return new URLSearchParams(scope.scope).toString();}
async function fetchSnapshot(){const r=await fetch("/api/v2/snapshot?"+params());if(!r.ok)throw new Error("snapshot_failed");return (await r.json()).data;}
function render(s){$("cloud").textContent="CONECTADO";$("pairs").textContent=`${s.radar.monitored} PARES`;$("score").textContent=`${s.score.wins} x ${s.score.losses}`;$("scope").textContent=`${s.scope.timeframe} • ${s.scope.market} • ${s.scope.recovery}`;$("candidates").textContent=s.radar.candidates.length?`${s.radar.candidates.length} oportunidade(s)`:"Sem oportunidades.";paint();}
function paint(){const s=scope.scope;qs("[data-tf]").forEach(b=>b.classList.toggle("selected",b.dataset.tf===s.timeframe));qs("[data-market]").forEach(b=>b.classList.toggle("selected",b.dataset.market===s.market));qs("[data-recovery]").forEach(b=>b.classList.toggle("selected",b.dataset.recovery===s.recovery));}
const sync=new SingleFlightSync(fetchSnapshot,async snap=>{const g=scope.select({});if(scope.accept(snap,g.generation))render(snap);});
function choose(attr,key){qs(`[data-${attr}]`).forEach(b=>b.onclick=()=>{scope.select({[key]:b.dataset[attr]});paint();sync.refresh();});}
choose("tf","timeframe");choose("market","market");choose("recovery","recovery");paint();sync.refresh();setInterval(()=>sync.refresh(),5000);
