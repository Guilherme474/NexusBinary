export class SingleFlightSync{
 #running=null;#queued=false;
 constructor(fetchSnapshot,applySnapshot){this.fetchSnapshot=fetchSnapshot;this.applySnapshot=applySnapshot;}
 refresh(){
  if(this.#running){this.#queued=true;return this.#running;}
  this.#running=(async()=>{try{do{this.#queued=false;const snapshot=await this.fetchSnapshot();await this.applySnapshot(snapshot);}while(this.#queued);}finally{this.#running=null;}})();
  return this.#running;
 }
}
