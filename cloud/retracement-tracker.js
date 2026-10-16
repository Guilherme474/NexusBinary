'use strict';
// Advisory tracking only. No broker orders and no Martingale.
const fs=require('fs'),path=require('path');
class RetracementTracker {
  constructor(limit=300,file=process.env.NEXUS_RETRACEMENT_HISTORY_FILE||'/app/data/retracement-history-v4.json'){
    this.records=new Map();this.limit=limit;this.file=file;
    // Reset the inaccurate legacy retracement records once; leave other Nexus histories untouched.
    if(file==='/app/data/retracement-history-v4.json'){
      for(const oldFile of ['/app/data/retracement-history.json','/app/data/retracement-history-v2.json','/app/data/retracement-history-v3.json']){
        try{fs.unlinkSync(oldFile);}catch(e){if(e.code!=='ENOENT')console.error('Legacy retracement cleanup failed:',e.message);}
      }
    }
    try{const data=JSON.parse(fs.readFileSync(file,'utf8'));if(Array.isArray(data))for(const r of data.slice(-limit))if(r&&r.id)this.records.set(r.id,r);}catch(_){}
  }
  save(){
    try{fs.mkdirSync(path.dirname(this.file),{recursive:true});const tmp=this.file+'.tmp';fs.writeFileSync(tmp,JSON.stringify([...this.records.values()]));fs.renameSync(tmp,this.file);}
    catch(e){console.error('Retracement history save failed:',e.message);}
  }
  update({asset,timeframe,isOtc,alerts,rows,now}){
    const prefix=timeframe+':'+(isOtc?'OTC':'REGULAR')+':'+asset+':';
    const live=rows.find(c=>c.from<=now&&c.to>now);
    let changed=false;
    for(const a of alerts||[]){
      if(!a||!Number.isFinite(a.price)||!Number.isFinite(a.expiryAt)||!['CALL','PUT'].includes(a.direction))continue;
      const id=prefix+a.id;
      // M1 touch window: only the first 30 seconds of the entry candle.
      const candleStart=a.expiryAt-(timeframe==='M5'?300000:60000);
      if((timeframe==='M1'&&now>candleStart+30000)||(timeframe==='M5'&&now>=a.expiryAt-60000))continue;
      if(this.records.has(id)||now>=a.expiryAt||!live||!Number.isFinite(live.close))continue;
      this.records.set(id,{id,asset,timeframe,isOtc,direction:a.direction,price:a.price,expiryAt:a.expiryAt,
        publishedAt:now,lastObserved:live.close,lastObservedAt:now,
        setup:a.setup||'REJECTION',anticipatory:a.setup==='ANTICIPATED_FALSE_BREAKOUT',
        baselineHigh:Number.isFinite(live.high)?live.high:null,
        baselineLow:Number.isFinite(live.low)?live.low:null,
        touchedAt:null,status:'WATCH'});changed=true;
    }
    for(const r of this.records.values()){
      if(!r.id.startsWith(prefix)||!['WATCH','TOUCHED'].includes(r.status))continue;
      const current=rows.find(c=>c.from<=now&&c.to>now);
      // Only observed live quotes AFTER publication qualify; past candle wicks never do.
      const touchDeadline=r.timeframe==='M1'?r.expiryAt-60000+30000:r.expiryAt-60000;
      if(r.status==='WATCH'&&current&&(r.timeframe==='M5'?now<touchDeadline:now<=touchDeadline)&&now<r.expiryAt&&Number.isFinite(current.close)&&
         Number.isFinite(current.receivedAt)&&current.receivedAt>=r.publishedAt&&now-current.receivedAt<=10000){
        const a=r.lastObserved,b=current.close,p=r.price;
        // Small, volatility-scaled tolerance for a near touch, not an arbitrary WIN.
        // Quote must be fresh and observed after publication.
        const completed=rows.filter(c=>c.confirmed===true&&c.to<=r.expiryAt&&
          Number.isFinite(c.high)&&Number.isFinite(c.low)).slice(-15);
        const averageRange=completed.length?
          completed.reduce((sum,c)=>sum+(c.high-c.low),0)/completed.length:0;
        const tolerance=Math.max(0,Math.min(averageRange*0.05,Math.abs(p)*0.0002));
        // A new candle extreme observed after publication is evidence of a touch.
        // Do not count highs/lows already present when the alert was published.
        const highExpanded=Number.isFinite(current.high)&&Number.isFinite(r.baselineHigh)&&
          current.high>r.baselineHigh&&current.high>=p-tolerance;
        const lowExpanded=Number.isFinite(current.low)&&Number.isFinite(r.baselineLow)&&
          current.low<r.baselineLow&&current.low<=p+tolerance;
        const wickReached=(a<p&&highExpanded)||(a>p&&lowExpanded);
        const reached=(a<=p&&b>=p)||(a>=p&&b<=p)||Math.abs(b-p)<=tolerance||wickReached;
        // Anticipated false breakout: decision comes from closed candles;
        // require only a fresh live touch in the M1 entry window.
        if(reached&&r.anticipatory){
          r.status='TOUCHED';r.touchedAt=now;r.touchPrice=p;
          r.touchType='ANTICIPATED_FALSE_BREAKOUT';r.entryPrice=b;
          r.confirmedAt=now;changed=true;
        }
        // A touch alone is NOT an entry. Require a later fresh quote
        // rejecting the level in the signal direction before the entry deadline.
        if(reached&&!r.anticipatory&&!Number.isFinite(r.pendingTouchAt)){
          r.pendingTouchAt=now;
          r.pendingTouchPrice=p;
          r.touchTolerance=tolerance;
          r.rejectionDistance=Math.max(tolerance*2,averageRange*0.12);
          changed=true;
        }
        if(!r.anticipatory&&Number.isFinite(r.pendingTouchAt)&&now>r.pendingTouchAt&&
           current.receivedAt>r.pendingTouchAt){
          const distance=Number.isFinite(r.rejectionDistance)?r.rejectionDistance:Math.max(tolerance*2,averageRange*0.12);
          const confirmed=r.direction==='CALL'?b>=p+distance:b<=p-distance;
          const broken=r.direction==='CALL'?b<p-Math.max(distance,averageRange*0.25):b>p+Math.max(distance,averageRange*0.25);
          if(confirmed){
            r.status='TOUCHED';r.touchedAt=now;r.touchPrice=p;
            r.touchType='CONFIRMED_REJECTION';r.entryPrice=b;
            r.confirmedAt=now;changed=true;
          }else if(broken){
            r.pendingTouchAt=null;r.pendingTouchPrice=null;changed=true;
          }
        }
        if(b!==r.lastObserved){r.lastObserved=b;r.lastObservedAt=now;changed=true;}
        if(Number.isFinite(current.high)&&current.high!==r.baselineHigh){r.baselineHigh=current.high;changed=true;}
        if(Number.isFinite(current.low)&&current.low!==r.baselineLow){r.baselineLow=current.low;changed=true;}
      }
      if(now>=r.expiryAt){
        const closed=rows.find(c=>c.to===r.expiryAt&&c.confirmed===true&&Number.isFinite(c.close));
        if(!closed)continue; // Wait for actual confirmed expiry price.
        r.closePrice=closed.close;
        const entry=Number.isFinite(r.entryPrice)?r.entryPrice:r.price;
        r.status=r.touchedAt===null?'NOT_REACHED':closed.close===entry?'DRAW':
          ((r.direction==='CALL'&&closed.close>entry)||(r.direction==='PUT'&&closed.close<entry))?'WIN':'LOSS';
        r.resolvedAt=now;changed=true;
      }
    }
    while(this.records.size>this.limit){this.records.delete(this.records.keys().next().value);changed=true;}
    if(changed)this.save();
    return [...this.records.values()].filter(r=>r.id.startsWith(prefix)).sort((a,b)=>b.expiryAt-a.expiryAt);
  }
  history(timeframe,isOtc){
    return [...this.records.values()].filter(r=>r.timeframe===timeframe&&r.isOtc===isOtc)
      .sort((a,b)=>b.expiryAt-a.expiryAt);
  }
}
module.exports={RetracementTracker};
