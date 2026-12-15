const { test, expect } = require('@playwright/test');

for (const finalResult of ['WIN_DIRECT','LOSS']) {
  test('Histórico atualiza a mesma linha para '+finalResult+' sem sair da aba', async ({ page }) => {
    await page.route('https://**/*', route => route.abort());
    await page.goto('/');
    await page.waitForFunction(() =>
      typeof window.NexusCloud?.onSnapshot === 'function' &&
      typeof window.NexusAndroid?.requestCloudHistoryPage === 'function'
    );
    const fixture=await page.evaluate(()=>{
      const date=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo'}).format(new Date());
      return {date,entryAt:Date.now()-30000,id:'pw-final-'+crypto.randomUUID()};
    });
    await page.evaluate(()=>{
      window.firebase={auth:()=>({currentUser:{
        uid:'nexus-final-history-user',getIdToken:async()=>'isolated-final-history-token'
      }})};
      localStorage.setItem('nexusStrategyTf','M1');
      localStorage.setItem('nexusRecoveryMode','G1');
      localStorage.setItem('nexusMarketMode','REGULAR');
      selectedTimeframe='M1';selectedRecovery='G1';historyMarketFilter='ALL';
      cloudTransportOnline=true;demoMode=false;
      nexusCloudSessionAuthorized=()=>true;
    });

    let stage='PENDING';
    await page.route('**/web-api/history*',route=>{
      const directResult=stage==='WIN_DIRECT'?'WIN':stage==='LOSS'?'LOSS':'PENDING';
      const row={
        id:fixture.id,profileKey:'M1:REGULAR',asset:'TEST',direction:'CALL',
        market:'REGULAR',isOtc:false,timeframe:'M1',recoveryMode:'G1',
        createdAt:fixture.entryAt,entryAt:fixture.entryAt,updatedAt:Date.now(),
        result:stage,finalResult:stage,
        direct:{asset:'TEST',direction:'CALL',timeframe:'M1',entryAt:fixture.entryAt,
          expiryAt:fixture.entryAt+60000,result:directResult}
      };
      return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({
        date:fixture.date,todayKey:fixture.date,offset:0,total:1,hasMore:false,
        availableDays:[fixture.date],stats:{total:stage==='PENDING'?0:1},rows:[row]
      })});
    });

    await page.locator('#binaryNavSet [data-view="history"]').evaluate(el=>el.click());
    await expect(page.locator('#history')).toHaveClass(/active/);
    await expect(page.locator('#historyList')).toContainText('EM ANDAMENTO');

    // Primeiro snapshot registra a operação direta como ativa no Cloud.
    await page.evaluate(({fixture})=>window.NexusCloud.onSnapshot({
      nexus:'online',connected:true,time:Date.now(),sync:{serverTime:Date.now()},hiddenIds:[],
      operations:{M1:{id:fixture.id,status:'DIRECT',stage:'DIRECT',timeframe:'M1',asset:'TEST',
        direction:'CALL',direct:{entryAt:fixture.entryAt,result:'PENDING'}},M5:null},
      radars:{M1:null,M5:null},radarResults:[],history:[],
      historiesByTimeframe:{M1:[],M5:[]},engineStatus:{},
      config:{timeframe:'M1',marketMode:'REGULAR',recovery:'G1'}
    }),{fixture});

    stage=finalResult;
    await page.evaluate(({fixture,finalResult})=>{
      const result=finalResult==='WIN_DIRECT'?'WIN':'LOSS';
      const row={id:fixture.id,profileKey:'M1:REGULAR',asset:'TEST',direction:'CALL',
        market:'REGULAR',timeframe:'M1',entryAt:fixture.entryAt,result:finalResult,finalResult,
        direct:{entryAt:fixture.entryAt,result}};
      window.NexusCloud.onSnapshot({
        nexus:'online',connected:true,time:Date.now(),sync:{serverTime:Date.now()},hiddenIds:[],
        operations:{M1:null,M5:null},radars:{M1:null,M5:null},radarResults:[],
        history:[row],historiesByTimeframe:{M1:[row],M5:[]},engineStatus:{},
        config:{timeframe:'M1',marketMode:'REGULAR',recovery:'G1'}
      });
    },{fixture,finalResult});

    await expect(page.locator('#historyList')).toContainText(finalResult==='WIN_DIRECT'?'WIN DIRETO':'LOSS',{timeout:5000});
    await expect(page.locator(`#historyList [data-history-id="${fixture.id}"]`)).toHaveCount(1);
    await expect(page.locator('#history')).toHaveClass(/active/);
  });
}
