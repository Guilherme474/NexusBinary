import { strategyKey } from "../core/contract.js";
export class ScopeController{
 #scope={timeframe:"M1",market:"REGULAR",recovery:"NONE"};#cache=new Map();#generation=0;
 get scope(){return {...this.#scope};}
 capture(){return {scope:this.scope,generation:this.#generation};}
 select(patch){const next={...this.#scope,...patch};if(strategyKey(next)!==strategyKey(this.#scope)){this.#scope=next;this.#generation++;}return this.capture();}
 accept(snapshot,generation){if(generation!==this.#generation)return false;if(strategyKey(snapshot.scope)!==strategyKey(this.#scope))return false;this.#cache.set(strategyKey(snapshot.scope),structuredClone(snapshot));return true;}
 current(){return structuredClone(this.#cache.get(strategyKey(this.#scope))||null);}
}
