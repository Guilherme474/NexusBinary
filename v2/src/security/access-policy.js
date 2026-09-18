export function accessState({subscription,trial,now=Date.now()}){
 const end=Number(subscription?.endsAt||subscription?.currentPeriodEnd||subscription?.expiresAt||0),active=subscription&&(subscription.active===true||["active","trialing"].includes(String(subscription.status||"").toLowerCase()))&&(!end||end>now);
 if(active)return {allowed:true,status:"PLAN_ACTIVE",endsAt:end||null};
 const trialEnd=Number(trial?.endsAt||0);if(trialEnd>now)return {allowed:true,status:"TRIAL_ACTIVE",endsAt:trialEnd};
 return {allowed:false,status:subscription?"PLAN_EXPIRED":trial?"TRIAL_COMPLETED":"NO_ACCESS",endsAt:end||trialEnd||null};
}
