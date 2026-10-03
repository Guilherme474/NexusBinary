'use strict';
const {spawn}=require('child_process');
const EventEmitter=require('events');
const path=require('path');

class PythonIQBridge extends EventEmitter {
  constructor({python=process.env.PYTHON_BIN||'python3',script=process.env.IQ_BRIDGE_SCRIPT||path.join(__dirname,'iq-option-python','bridge_async.py'),env=process.env,timeoutMs=45000}={}) {
    super();
    this.python=python;this.script=script;this.env=env;this.timeoutMs=timeoutMs;
    this.proc=null;this.starting=null;this.pending=new Map();this.sequence=0;
    this.setMaxListeners(100);
  }
  async health(){await this.connect();return {source:'IQ_OPTION',connected:Boolean(this.proc&&!this.proc.killed)}}
  async connect(){
    if(this.starting)return this.starting;
    if(this.proc&&!this.proc.killed)return;
    const proc=spawn(this.python,[this.script],{env:this.env,stdio:['pipe','pipe','pipe']});
    this.proc=proc;
    this.starting=new Promise((resolve,reject)=>{
      let settled=false,buffer='';
      const timer=setTimeout(()=>{fail(new Error('IQ_BRIDGE_READY_TIMEOUT'));proc.kill('SIGKILL')},this.timeoutMs);
      const ready=()=>{if(!settled){settled=true;clearTimeout(timer);resolve()}};
      const fail=e=>{if(!settled){settled=true;clearTimeout(timer);reject(e)}};
      proc.stdout.on('data',chunk=>{
        buffer+=chunk.toString();
        let index;
        while((index=buffer.indexOf('\n'))>=0){
          const line=buffer.slice(0,index);buffer=buffer.slice(index+1);
          if(!line.trim())continue;
          try{
            const message=JSON.parse(line);
            if(message.type==='ready')ready();
            else if(message.type==='auth_error'){
              const kind=String(message.errorClass||'Error').replace(/[^A-Za-z0-9_]/g,'').slice(0,60);
              let detail=String(message.message||'').replace(/[\r\n]+/g,' ').slice(0,120);
              for(const secret of [this.env.IQ_PASSWORD,this.env.IQ_OPTION_PASSWORD,this.env.IQ_IDENTIFIER,this.env.IQ_OPTION_EMAIL]){
                if(secret)detail=detail.split(String(secret)).join('[REDACTED]');
              }
              detail=detail.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,'[EMAIL]');
              fail(new Error('IQ_BRIDGE_AUTH_'+kind+(detail?': '+detail:'')));
            }else this.route(message);
          }
          catch(e){this.emit('bridge-error',{message:'IQ_BRIDGE_BAD_JSON: '+e.message})}
        }
      });
      proc.stderr.on('data',chunk=>this.emit('stderr',chunk.toString()));
      proc.on('error',fail);
      proc.on('exit',(code,signal)=>{
        if(this.proc===proc)this.proc=null;
        const error=new Error('IQ_BRIDGE_EXIT_'+(code??signal));
        fail(error);
        for(const pending of this.pending.values()){clearTimeout(pending.timer);pending.reject(error)}
        this.pending.clear();
        this.emit('exit',code);
      });
    }).finally(()=>{this.starting=null});
    return this.starting;
  }
  route(m){
    if(m.type==='candle'){this.emit('candle',m);return}
    if(m.type==='reconnect_wait'||m.type==='reconnected'){this.emit('connection-state',m);return}
    if(m.type==='stream_started'){this.emit('stream-started',m);return}
    if(m.type==='stream_empty'){this.emit('stream-empty',m);return}
    if(m.type==='stream_gap'){this.emit('stream-gap',m);return}
    if(m.type==='stream_gap_recovered'||m.type==='stream_gap_recovery_error'){this.emit('stream-gap-recovery',m);return}
    const pending=this.pending.get(String(m.requestId));
    if(pending&&(m.type===pending.type||m.type==='error')){
      this.pending.delete(String(m.requestId));clearTimeout(pending.timer);
      if(m.type==='error')pending.reject(new Error(m.message||'IQ_BRIDGE_ERROR'));
      else pending.resolve(m.type==='assets'?m.items||[]:m.items||[]);
    }
    if(m.type==='error')this.emit('bridge-error',m);
  }
  async request(cmd,fields={},timeoutMs=this.timeoutMs){
    await this.connect();
    const id=String(++this.sequence),type=cmd==='assets'?'assets':'history';
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{
        this.pending.delete(id);
        reject(new Error(cmd==='history'?'IQ_HISTORY_TIMEOUT':'IQ_ASSETS_TIMEOUT'));
        // A timed-out request does not invalidate every live subscription.
        // Python bounds each history call and stream recovery owns reconnection.
      },timeoutMs);
      this.pending.set(id,{type,resolve,reject,timer});
      try{this.proc.stdin.write(JSON.stringify({cmd,...fields,requestId:id})+'\n')}
      catch(e){clearTimeout(timer);this.pending.delete(id);reject(e)}
    });
  }
  listAssets(){return this.request('assets')}
  history({symbol,timeframe,count=120,end}){return this.request('history',{symbol,timeframe,count,end})}
  subscribe({symbol,timeframe},cb){
    const fn=m=>{if(m.symbol===symbol&&m.timeframe===timeframe)cb(m)};
    this.on('candle',fn);
    if(!this.proc)throw new Error('IQ_BRIDGE_NOT_RUNNING');
    this.proc.stdin.write(JSON.stringify({cmd:'subscribe',symbol,timeframe})+'\n');
    return()=>this.off('candle',fn);
  }
  async disconnect(){
    const proc=this.proc;
    if(proc){this.proc=null;proc.kill('SIGTERM')}
  }
}
module.exports={PythonIQBridge};
