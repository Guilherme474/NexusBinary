/* Legacy commercial-access list intentionally disabled.
   Subscription/account management now lives only in the secure admin dashboard.
   Remove stale DOM copies left by older cached bundles. */
(function(){
 'use strict';
 function removeLegacy(){
  document.querySelectorAll('.nexus-admin-users,#nexusAdminAccountsRow,[data-nexus-commercial-access]').forEach(el=>el.remove());
  document.querySelectorAll('button,a').forEach(el=>{
   if((el.textContent||'').trim()==='Acessos comerciais')el.remove();
  });
 }
 removeLegacy();
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',removeLegacy,{once:true});
 try{new MutationObserver(removeLegacy).observe(document.documentElement,{childList:true,subtree:true})}catch(_){}
})();