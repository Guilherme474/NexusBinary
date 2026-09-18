import {strategyKey} from "../core/contract.js";
export class NotificationService{
 constructor({registry,preferences,deduplicator,send}){Object.assign(this,{registry,preferences,deduplicator,send});}
 async signal(scope,signal){const key=`signal:${strategyKey(scope)}:${signal.id}`;if(!this.deduplicator.shouldSend(key))return 0;let sent=0;for(const uid of this.registry.users()){const p=this.preferences.get(uid);if(!p.notifications||p.timeframe!==scope.timeframe||p.market!==scope.market||p.recovery!==scope.recovery)continue;for(const token of this.registry.targets(uid)){await this.send(token,{kind:"SIGNAL",scope,signal});sent++;}}return sent;}
}
