'use strict';
// Advisory retracement outcomes, isolated from executable M1/M5 operations.
class RetracementTracker {
  constructor(limit=300){this.records=new Map();this.limit=limit;}
  update({asset,timeframe,isOtc,alerts,rows,now}){
    const prefix=timeframe+':'+(isOtc?'OTC':'REGULAR')+':'+asset+':';
    const live=rows.find(c=>c.from<=now&&c.to>now);
    for(const a of alerts||[]){
      if(!a||!Number.isFinite(a.price)||!Number.isFinite(a.expiryAt)||!['CALL','PUT'].includes(a.direction))continue;
      const id=prefix+a.id;
      if(this.records.has(id)||now>=a.expiryAt||!live||!Number.isFinite(live.close))continue;
      this.records.set(id,{id,asset,timeframe,isOtc,direction:a.direction,price:a.price,expiryAt:a.expiryAt,
        publishedAt:now,lastObserved:live.close,touchedAt:null,status:'WATCH'});
    }
    for(const r of this.records.values()){
      if(!r.id.startsWith(prefix)||r.status!=='WATCH'&&r.status!=='TOUCHED')continue;
      const current=rows.find(c=>c.from<=now&&c.to>now);
      // A newly published alert cannot claim a past wick as a real entry.
      // Only a price crossing observed after publication confirms the touch.
      if(r.status==='WATCH'&&current&&now<r.expiryAt&&Number.isFinite(current.close)){
        const a=r.lastObserved,b=current.close,p=r.price;
        if((a<=p&&b>=p)||(a>=p&&b<=p)){
          r.status='TOUCHED';r.touchedAt=now;
        }
        r.lastObserved=b;
      }
      if(now>=r.expiryAt){
        const closed=rows.find(c=>c.to===r.expiryAt&&c.confirmed===true&&Number.isFinite(c.close));
        if(!closed){r.status=r.status==='TOUCHED'?'TOUCHED':'WATCH';continue;}
        r.closePrice=closed.close;
        r.status=r.touchedAt===null?'NOT_REACHED':closed.close===r.price?'DRAW':
          ((r.direction==='CALL'&&closed.close>r.price)||(r.direction==='PUT'&&closed.close<r.price))?'WIN':'LOSS';
        r.resolvedAt=now;
      }
    }
    while(this.records.size>this.limit)this.records.delete(this.records.keys().next().value);
    return [...this.records.values()].filter(r=>r.id.startsWith(prefix)).sort((a,b)=>b.expiryAt-a.expiryAt);
  }
}
module.exports={RetracementTracker};
