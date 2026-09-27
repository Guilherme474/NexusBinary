'use strict';
const {spawn}=require('child_process');const EventEmitter=require('events');
class PythonIQBridge extends EventEmitter{
 constructor({python=process.env.PYTHON_BIN||'python3',script=require('path').join(__dirname,'iq-option-python','bridge.py'),env=process.env}={}){super();this.python=python;this.script=script;this.env=env;this.proc=null;this.pendingAssets=[];this.pendingHistory=new Map();this.setMaxListeners(100)}
 async health(){if(!this.proc)await this.connect();return{source:'IQ_OPTION',connected:Boolean(this.proc&&!this.proc.killed)}}
 async connect(){if(this.proc)return;this.proc=spawn(this.python,[this.script],{env:this.env,stdio:['pipe','pipe','pipe']});let buf='';this.proc.stdout.on('data',d=>{buf+=d.toString();let i;while((i=buf.indexOf('\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);if(!line.trim())continue;try{this.route(JSON.parse(line))}catch(e){this.emit('error',e)}}});this.proc.stderr.on('data',d=>this.emit('stderr',d.toString()));this.proc.on('exit',code=>{this.proc=null;this.emit('exit',code)})}
 route(m){if(m.type==='assets'){const p=this.pendingAssets.shift();if(p)p.resolve(m.items||[]);return}if(m.type==='history'){const k=m.symbol+':'+m.timeframe,p=this.pendingHistory.get(k);if(p){this.pendingHistory.delete(k);p.resolve(m.items||[])}return}if(m.type==='candle'){this.emit('candle',m);return}if(m.type==='stream_started'){this.emit('stream-started',m);return}if(m.type==='stream_empty'){this.emit('stream-empty',m);return}if(m.type==='error'){const p=this.pendingAssets.shift();if(p)p.reject(new Error(m.message||'IQ_BRIDGE_ERROR'));this.emit('bridge-error',m)}}
 send(m){if(!this.proc)throw new Error('IQ_BRIDGE_NOT_RUNNING');this.proc.stdin.write(JSON.stringify(m)+'\n')}
 async listAssets(){await this.connect();return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('IQ_ASSETS_TIMEOUT')),20000);this.pendingAssets.push({resolve:x=>{clearTimeout(timer);resolve(x)},reject});this.send({cmd:'assets'})})}
 async history({symbol,timeframe,count=120}){await this.connect();const k=symbol+':'+timeframe;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.pendingHistory.delete(k);reject(new Error('IQ_HISTORY_TIMEOUT'))},20000);this.pendingHistory.set(k,{resolve:x=>{clearTimeout(timer);resolve(x)},reject});this.send({cmd:'history',symbol,timeframe,count})})}
 subscribe({symbol,timeframe},cb){const fn=m=>{if(m.symbol===symbol&&m.timeframe===timeframe)cb({...m,candle:m.candle})};this.on('candle',fn);this.send({cmd:'subscribe',symbol,timeframe});return()=>this.off('candle',fn)}
 async disconnect(){if(this.proc){this.proc.kill('SIGTERM');this.proc=null}}
}
module.exports={PythonIQBridge};
