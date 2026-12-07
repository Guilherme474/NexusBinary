"use strict";

const M1=60000, M5=300000;
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
const num=(value,fallback)=>Number.isFinite(Number(value))?Number(value):fallback;
const CONFIG={
  pivotN:clamp(Math.round(num(process.env.NEXUS_H1_M1_PIVOT_N,3)),2,8),
  lookback:clamp(Math.round(num(process.env.NEXUS_H1_M1_PIVOT_LOOKBACK,100)),60,120),
  minPivotDistance:Math.max(2,Math.round(num(process.env.NEXUS_H1_M1_MIN_PIVOT_DISTANCE,10))),
  minSlopeAtr:Math.max(0,num(process.env.NEXUS_H1_M1_MIN_SLOPE_ATR,0.01)),
  maxSlopeAtr:Math.max(0.02,num(process.env.NEXUS_H1_M1_MAX_SLOPE_ATR,0.35)),
  touchAtr:Math.max(0.05,num(process.env.NEXUS_H1_M1_TOUCH_ATR,0.2)),
  cooldownCandles:Math.max(0,Math.round(num(process.env.NEXUS_H1_M1_PAIR_COOLDOWN,3))),
  expiryCandles:clamp(Math.round(num(process.env.NEXUS_H1_M1_EXPIRY_CANDLES,1)),1,2),
  channelEnabled:String(process.env.NEXUS_H1_M1_CHANNEL_ENABLED||"false").toLowerCase()==="true"
};

function atr(rows,period=14){
  if(rows.length<period+1)return null;
  const values=[];
  for(let i=1;i<rows.length;i++){
    const c=rows[i],p=rows[i-1];
    values.push(Math.max(c.high-c.low,Math.abs(c.high-p.close),Math.abs(c.low-p.close)));
  }
  const tail=values.slice(-period);
  return tail.length===period?tail.reduce((a,b)=>a+b,0)/period:null;
}
function rsi(rows,period=14){
  if(rows.length<period+1)return null;
  let gain=0,loss=0;
  for(let i=rows.length-period;i<rows.length;i++){
    const change=rows[i].close-rows[i-1].close;
    if(change>0)gain+=change;else loss-=change;
  }
  if(loss===0)return gain===0?50:100;
  return 100-(100/(1+gain/loss));
}
function ema(values,period=50){
  if(values.length<period)return null;
  const k=2/(period+1);
  let value=values.slice(0,period).reduce((a,b)=>a+b,0)/period;
  for(const next of values.slice(period))value=next*k+value*(1-k);
  return value;
}
function pivots(rows,n){
  const highs=[],lows=[];
  for(let i=n;i<rows.length-n;i++){
    const c=rows[i];
    let isHigh=true,isLow=true;
    for(let j=i-n;j<=i+n;j++){
      if(j===i)continue;
      if(rows[j].high>=c.high)isHigh=false;
      if(rows[j].low<=c.low)isLow=false;
      if(!isHigh&&!isLow)break;
    }
    if(isHigh)highs.push({index:i,at:c.from,price:c.high});
    if(isLow)lows.push({index:i,at:c.from,price:c.low});
  }
  return {highs,lows};
}
function candlePattern(c,prev,direction){
  const body=Math.abs(c.close-c.open);
  const lower=Math.min(c.open,c.close)-c.low;
  const upper=c.high-Math.max(c.open,c.close);
  const bullishEngulf=prev&&prev.close<prev.open&&c.close>c.open&&c.open<=prev.close&&c.close>=prev.open;
  const bearishEngulf=prev&&prev.close>prev.open&&c.close<c.open&&c.open>=prev.close&&c.close<=prev.open;
  if(direction==="CALL"){
    if(lower>=Math.max(body*1.5,1e-12))return "PAVIO_REJEICAO";
    if(bullishEngulf)return "ENGOLFO";
  }else{
    if(upper>=Math.max(body*1.5,1e-12))return "PAVIO_REJEICAO";
    if(bearishEngulf)return "ENGOLFO";
  }
  return null;
}
function lineAt(line,index){return line.price1+line.slope*(index-line.index1);}
function touchIndices(rows,line,start,end,tolerance,side){
  const out=[];
  for(let i=start;i<=end;i++){
    const c=rows[i],price=lineAt(line,i);
    const wick=side==="LOW"?c.low:c.high;
    if(Math.abs(wick-price)<=tolerance)out.push(i);
  }
  return out;
}
function findTrendline(rows,atrValue,n,minDistance,minSlopeAtr,maxSlopeAtr,tolerance){
  const points=pivots(rows,n),last=rows.length-1,candidates=[];
  for(const [side,list] of [["LOW",points.lows],["HIGH",points.highs]]){
    for(let b=list.length-1;b>=1;b--){
      const second=list[b];
      for(let a=b-1;a>=0;a--){
        const first=list[a],distance=second.index-first.index;
        if(distance<minDistance)continue;
        const rising=side==="LOW"&&second.price>first.price;
        const falling=side==="HIGH"&&second.price<first.price;
        if(!rising&&!falling)continue;
        const slope=(second.price-first.price)/distance;
        const normalized=Math.abs(slope)/atrValue;
        if(normalized<minSlopeAtr||normalized>maxSlopeAtr)continue;
        const line={side,index1:first.index,price1:first.price,index2:second.index,price2:second.price,slope};
        let broken=false;
        for(let i=first.index+1;i<=last;i++){
          const close=rows[i].close,at=lineAt(line,i);
          if((rising&&close<at)||(falling&&close>at)){broken=true;break;}
        }
        if(broken)continue;
        const touches=touchIndices(rows,line,first.index,last,tolerance,side);
        if(touches.length>3)continue;
        if(touches.length!==3||touches[2]!==last)continue;
        candidates.push({...line,rising,touches,touchCount:touches.length,
          id:[side,first.at,second.at,first.price.toPrecision(12),second.price.toPrecision(12)].join(":")});
      }
    }
  }
  candidates.sort((a,b)=>b.index2-a.index2);
  return candidates[0]||null;
}
function findBaseTrendline(rows,atrValue,n,minDistance,minSlopeAtr,maxSlopeAtr){
  const points=pivots(rows,n),last=rows.length-1,candidates=[];
  for(const [side,list] of [["LOW",points.lows],["HIGH",points.highs]]){
    for(let b=list.length-1;b>=1;b--)for(let a=b-1;a>=0;a--){
      const first=list[a],second=list[b],distance=second.index-first.index;
      if(distance<minDistance)continue;
      const rising=side==="LOW"&&second.price>first.price;
      const falling=side==="HIGH"&&second.price<first.price;
      if(!rising&&!falling)continue;
      const slope=(second.price-first.price)/distance,normalized=Math.abs(slope)/atrValue;
      if(normalized<minSlopeAtr||normalized>maxSlopeAtr)continue;
      const line={side,index1:first.index,price1:first.price,index2:second.index,price2:second.price,slope,rising};
      let broken=false;
      for(let i=first.index+1;i<=last;i++){
        const close=rows[i].close,at=lineAt(line,i);
        if((rising&&close<at)||(falling&&close>at)){broken=true;break;}
      }
      if(broken)continue;
      candidates.push(line);
    }
  }
  candidates.sort((a,b)=>b.index2-a.index2);
  return candidates[0]||null;
}

function evaluateM1Trendline({m1=[],m5=[],entryAt,settings={}}={}){
  const cfg={...CONFIG,...settings};
  const rows=m1.filter(c=>c&&c.confirmed!==false&&Number(c.to)<=Number(entryAt)).slice(-cfg.lookback);
  if(!rows.length)return {ok:false,reason:"M1_TRIGGER_CANDLE_NOT_CLOSED",candles:0};
  // O feed pode entregar o candle confirmado com atraso de uma atualização.
  // Não exigir igualdade exata entre candle.to e entryAt: isso bloqueava todos
  // os pares quando o último candle fechado chegava uma fronteira antes.
  const triggerCloseAt=Number(rows.at(-1).to||Number(rows.at(-1).from)+60000);
  const triggerLag=Number(entryAt)-triggerCloseAt;
  if(triggerLag<0||triggerLag>60000)return {ok:false,reason:"M1_TRIGGER_CANDLE_STALE",candles:rows.length,lastCandleTo:triggerCloseAt,entryAt,lagMs:triggerLag};
  if(rows.length<Math.max(60,cfg.pivotN*2+20))return {ok:false,reason:"M1_HISTORY_INSUFFICIENT",candles:rows.length};
  const current=rows.at(-1),previous=rows.at(-2),atrValue=atr(rows,14),rsiValue=rsi(rows,14);
  if(!atrValue||!Number.isFinite(rsiValue))return {ok:false,reason:"M1_ATR_RSI_UNAVAILABLE"};
  if(current.high-current.low>2*atrValue)return {ok:false,reason:"SIGNAL_CANDLE_OVER_2_ATR",range:current.high-current.low,atr:atrValue};
  const m5Rows=m5.filter(c=>c&&c.confirmed!==false&&Number(c.to)<=Number(entryAt));
  const m5Closes=m5Rows.slice(-80).map(c=>c.close),ema50=ema(m5Closes,50);
  if(!ema50)return {ok:false,reason:"M5_EMA50_HISTORY_INSUFFICIENT",candles:m5Closes.length};
  const m5Close=m5Rows.at(-1).close;
  const tolerance=atrValue*cfg.touchAtr;
  const line=findTrendline(rows,atrValue,cfg.pivotN,cfg.minPivotDistance,cfg.minSlopeAtr,cfg.maxSlopeAtr,tolerance);
  if(line){
    const direction=line.rising?"CALL":"PUT";
    const linePrice=lineAt(line,rows.length-1);
    const touched=Math.abs((line.side==="LOW"?current.low:current.high)-linePrice)<=tolerance;
    const rejected=direction==="CALL"?current.close>linePrice:current.close<linePrice;
    const pattern=candlePattern(current,previous,direction);
    const rsiOk=direction==="CALL"?rsiValue>40:rsiValue<60;
    const m5Ok=direction==="CALL"?m5Close>ema50:m5Close<ema50;
    if(touched&&rejected&&pattern&&rsiOk&&m5Ok){
      return {ok:true,asset:current.asset,direction,strategyType:"TENDENCIA",lineId:line.id,
        lineTouches:line.touchCount,slope:line.slope,slopeAtr:Math.abs(line.slope)/atrValue,
        rsi:rsiValue,atr:atrValue,triggerType:pattern,linePrice,tolerance,m5Ema50:ema50,
        pivot1At:rows[line.index1].from,pivot2At:rows[line.index2].from,
        detected_at:Number(entryAt),entry_time:Number(entryAt),candles:rows.length};
    }
    const reason=!touched?"THIRD_TOUCH_OUTSIDE_TOLERANCE":!rejected?"CANDLE_CLOSED_WRONG_SIDE_OF_LINE":
      !pattern?"NO_REJECTION_OR_ENGULFING":!rsiOk?"RSI_FILTER":!m5Ok?"M5_EMA50_NOT_ALIGNED":"TRENDLINE_NOT_TRIGGERED";
    return {ok:false,reason,asset:current.asset,lineTouches:line.touchCount,rsi:rsiValue,slope:line.slope};
  }
  if(cfg.channelEnabled){
    const base=findBaseTrendline(rows,atrValue,cfg.pivotN,cfg.minPivotDistance,cfg.minSlopeAtr,cfg.maxSlopeAtr);
    if(base){
      const points=pivots(rows,cfg.pivotN);
      const extremes=base.rising?points.highs:points.lows;
      const extreme=base.rising?extremes.reduce((a,b)=>!a||b.price>a.price?b:a,null):
        extremes.reduce((a,b)=>!a||b.price<a.price?b:a,null);
      if(extreme){
        const channel={...base,index1:extreme.index,price1:extreme.price};
        const linePrice=lineAt(channel,rows.length-1);
        const side=base.rising?"HIGH":"LOW";
        const touched=Math.abs((side==="HIGH"?current.high:current.low)-linePrice)<=tolerance;
        const direction=base.rising?"PUT":"CALL";
        const rejected=direction==="PUT"?current.close<linePrice:current.close>linePrice;
        const pattern=candlePattern(current,previous,direction);
        const rsiOk=direction==="CALL"?rsiValue>40:rsiValue<60;
        if(touched&&rejected&&pattern&&rsiOk){
          const touches=touchIndices(rows,channel,Math.max(0,extreme.index),rows.length-1,tolerance,side);
          const id="CHANNEL:"+base.side+":"+base.index1+":"+base.index2+":"+extreme.at;
          return {ok:true,asset:current.asset,direction,strategyType:"CANAL",lineId:id,
            lineTouches:touches.length,slope:base.slope,slopeAtr:Math.abs(base.slope)/atrValue,
            rsi:rsiValue,atr:atrValue,triggerType:pattern,linePrice,tolerance,m5Ema50:ema50,
            pivot1At:rows[base.index1].from,pivot2At:rows[base.index2].from,
            detected_at:Number(entryAt),entry_time:Number(entryAt),candles:rows.length};
        }
      }
    }
  }
  return {ok:false,reason:line?"TRENDLINE_NO_TRIGGER":"NO_VALID_THIRD_TRENDLINE_TOUCH",
    asset:current.asset,rsi:rsiValue,atr:atrValue,channelEnabled:cfg.channelEnabled};
}
module.exports={CONFIG,evaluateM1Trendline};
