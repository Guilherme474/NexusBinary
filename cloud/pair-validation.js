'use strict';

// Prospective paper evidence only. Bump VERSION whenever the sampled strategy changes.
const VERSION = 'direct-inverse-strict-v3';
const DAY = 86400000;
const POLICY = Object.freeze({ minSamples:80, windowMs:7*DAY, freshnessMs:DAY,
  minSpanMs:DAY, sampleSpacingMs:1200000, minRate:0.70, recentCount:20, maxStored:240, missingAfterMs:3600000 });
const duration = tf => tf === 'M5' ? 300000 : 60000;
const keyFor = s => `${s.timeframe}:${s.isOtc ? 'OTC' : 'REGULAR'}:${s.asset}`;
function wilsonLower(wins, n) {
  if (!n) return 0;
  const z=1.96, p=wins/n;
  return (p+z*z/(2*n)-z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n)))/(1+z*z/n);
}
function valid(s) {
  return s && ['M1','M5'].includes(s.timeframe) && typeof s.asset==='string' &&
    typeof s.isOtc==='boolean' && ['CALL','PUT'].includes(s.direction) &&
    Number.isFinite(s.createdAt) && Number.isFinite(s.entryAt) && s.createdAt<s.entryAt &&
    s.expiryAt===s.entryAt+duration(s.timeframe) &&
    Number.isFinite(s.payout) && s.payout>0 && s.payout<=100;
}
class PairValidation {
  constructor(raw) {
    this.records = Object.create(null);
    if (raw?.version !== VERSION || !raw.records || typeof raw.records!=='object') return;
    for (const [key, rows] of Object.entries(raw.records)) {
      if (!Array.isArray(rows)) continue;
      const seen=new Set();
      this.records[key]=rows.filter(s=>valid(s) && keyFor(s)===key &&
        ['PENDING','WIN','LOSS','DRAW','UNKNOWN'].includes(s.result) &&
        !seen.has(s.entryAt) && seen.add(s.entryAt)).sort((a,b)=>a.entryAt-b.entryAt).slice(-POLICY.maxStored);
    }
  }
  snapshot() { return {version:VERSION, records:this.records}; }
  selectionEvidence(candidate, t) {
    const rows=(this.records[keyFor(candidate)] || []).filter(s=>
      s.expiryAt<=t && s.expiryAt>=t-POLICY.freshnessMs &&
      ['WIN','LOSS','DRAW'].includes(s.result)).slice(-POLICY.recentCount);
    const wins=rows.filter(s=>s.result==='WIN').length;
    const resolved=rows.filter(s=>s.result!=='DRAW');
    return {samples:rows.length,wins,
      // Shrink small observations toward neutral; this is a rank, not a forecast.
      rank:rows.length>=POLICY.recentCount?(wins+10)/(rows.length+20):0.5,
      resolvedSamples:resolved.length,
      upper95:resolved.length?1-wilsonLower(resolved.length-wins,resolved.length):1};
  }
  entryDecision(candidate, t) {
    const report=this.assess(candidate,t);
    const rows=(this.records[keyFor(candidate)] || []).filter(s=>
      s.expiryAt<=t && s.expiryAt>=t-POLICY.windowMs && s.result!=='PENDING');
    const recent=rows.slice(-POLICY.recentCount);
    let entryAllowed=report.qualified || ['insufficient_evidence','insufficient_time_span','stale_evidence'].includes(report.reason);
    let entryReason=report.qualified?'qualified_paper_evidence':entryAllowed?'technical_filters_while_validating':report.reason;
    const selection=this.selectionEvidence(candidate,t);
    if(candidate.timeframe==='M1') {
      // Qualification is a stronger claim than permission to run strict technical
      // signals. Do not silently turn the 70% qualification target into a global
      // warmup gate as pairs reach 20 samples. Missing data still blocks.
      entryAllowed=!['missing_results','unresolved_evidence'].includes(report.reason) &&
        (candidate.isOtc===false || (Number.isFinite(candidate.payout) && candidate.payout>0 && candidate.payout<=100));
      entryReason=report.qualified?'qualified_paper_evidence':entryAllowed?'technical_filters_with_evidence_ranking':report.reason;
    }
    // Poor observed performance blocks only the affected pair/profile.
    if(rows.length>=3 && rows.slice(-3).every(s=>s.result==='LOSS')) {
      entryAllowed=false;entryReason='consecutive_direct_losses';
    } else if(candidate.timeframe==='M1' && selection.resolvedSamples>=POLICY.recentCount &&
      selection.upper95<1/(1+candidate.payout/100)) {
      entryAllowed=false;entryReason='recent_direct_underperformance';
    } else if(candidate.timeframe!=='M1' && recent.length===POLICY.recentCount && recent.filter(s=>s.result==='WIN').length/recent.length<POLICY.minRate) {
      entryAllowed=false;entryReason='weak_recent_direct_results';
    }
    return {...report,selectionEvidence:selection,mode:'TECHNICAL_WITH_PARALLEL_VALIDATION',entryAllowed,entryReason};
  }
  schedule(candidate, entryAt, createdAt) {
    const s={asset:candidate.asset,timeframe:candidate.timeframe,isOtc:candidate.isOtc,
      direction:candidate.direction,payout:candidate.payout,createdAt,entryAt,
      expiryAt:entryAt+duration(candidate.timeframe),result:'PENDING'};
    if (!valid(s)) return false;
    const key=keyFor(s), rows=this.records[key] || (this.records[key]=[]);
    // Never duplicate or rewrite a forecast after restart / repeated tick.
    if (rows.some(r=>r.entryAt+POLICY.sampleSpacingMs>entryAt)) return false;
    rows.push(s);
    if(rows.length>POLICY.maxStored) rows.splice(0,rows.length-POLICY.maxStored);
    return true;
  }
  settle(t, pricesFor) {
    let changed=false;
    for(const rows of Object.values(this.records)) for(const s of rows) {
      if(s.result!=='PENDING' || t<s.expiryAt) continue;
      const prices=pricesFor(s);
      if(prices && Number.isFinite(prices.entry) && Number.isFinite(prices.exit)) {
        s.entryPrice=prices.entry; s.exitPrice=prices.exit;
        s.result=prices.entry===prices.exit?'DRAW':
          ((s.direction==='CALL')===(prices.exit>prices.entry)?'WIN':'LOSS');
      } else if(t-s.expiryAt>=POLICY.missingAfterMs) s.result='UNKNOWN';
      else continue;
      s.settledAt=t;changed=true;
    }
    return changed;
  }
  assess(candidate, t) {
    const all=this.records[keyFor(candidate)] || [];
    const rows=all.filter(s=>s.expiryAt<=t && s.expiryAt>=t-POLICY.windowMs && s.result!=='PENDING').slice(-POLICY.minSamples);
    const report={version:VERSION,basis:'PROSPECTIVE_PAPER_DIRECT',qualified:false,
      samples:rows.length,required:POLICY.minSamples,reason:'insufficient_evidence'};
    if(rows.length<POLICY.minSamples) return report;
    const first=rows.slice(0,40), holdout=rows.slice(40), recent=rows.slice(-POLICY.recentCount);
    const rate=rs=>rs.filter(s=>s.result==='WIN').length/rs.length;
    const net=rs=>rs.reduce((n,s)=>n+(s.result==='WIN'?s.payout/100:s.result==='DRAW'?0:-1),0);
    Object.assign(report,{directRate:rate(rows),initialRate:rate(first),validationRate:rate(holdout),
      recentRate:rate(recent),lastExpiryAt:rows.at(-1).expiryAt,
      validationLower95:wilsonLower(holdout.filter(s=>s.result==='WIN').length,holdout.length)});
    // Pending overdue or absent results must never improve the success rate.
    if(all.some(s=>s.result==='PENDING' && s.expiryAt+30000<t)) report.reason='unresolved_evidence';
    else if(t-rows.at(-1).expiryAt>POLICY.freshnessMs) report.reason='stale_evidence';
    else if(rows.at(-1).entryAt-rows[0].entryAt<POLICY.minSpanMs) report.reason='insufficient_time_span';
    else if(rows.some(s=>s.result==='UNKNOWN')) report.reason='missing_results';
    else if(rows.slice(-3).every(s=>s.result==='LOSS')) report.reason='consecutive_direct_losses';
    else if(rate(first)<POLICY.minRate || rate(holdout)<POLICY.minRate || rate(recent)<POLICY.minRate) report.reason='weak_direct_results';
    else if(!Number.isFinite(candidate.payout) || candidate.payout<=0 || candidate.payout>100 ||
      report.validationLower95<=1/(1+candidate.payout/100) || net(first)<=0 || net(holdout)<=0) report.reason='insufficient_payout_margin';
    else {report.qualified=true;report.reason='qualified_paper_evidence';}
    return report;
  }
}
module.exports={PairValidation,POLICY,VERSION,wilsonLower,keyFor};
