// Browser compatibility layer. The visual interface remains the original APK frontend.
(function(){
  if(window.NexusAndroid) return;
  const noop=()=>{};
  window.NexusAndroid={
    setCloudAuthToken:noop,setCloudConfig:noop,setCloudStrategy:noop,setCloudStrategyMode:noop,
    setPushEnabled:noop,startCloud:noop,pauseCloud:noop,requestCloudSync:noop,notifySignal:noop,
    connectIqOption:noop,forgetIqOptionSession:noop,clearCloudHistoryDate:noop,requestCloudHistoryPage:noop,
    activateTrialSecure:noop,checkTrialSecure:noop,bindAccountSecure:noop,requestHistoryBackfill:noop
  };
  if('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(()=>{});
})();
