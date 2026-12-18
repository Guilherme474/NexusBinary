const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const root = path.resolve(__dirname, '..');
const app = fs.readFileSync(path.join(root,'web/app.js'),'utf8');
const start = app.indexOf('let nexusResultToastTimer=');
const end = app.indexOf('function notify(',start);
assert.ok(start >= 0 && end > start,'production result-toast implementation must exist');
const productionToastCode = app.slice(start,end);

(async()=>{
  let browser;
  try{
    browser=await chromium.launch({headless:true,args:['--no-sandbox']});
    const page=await browser.newPage();
    await page.setContent('<!doctype html><html lang="pt-BR"><body></body></html>');
    await page.addScriptTag({content:productionToastCode});
    assert.equal(await page.evaluate(()=>typeof window.NexusBinaryShowResultToast),'function',
      'the production floating-result handler must be available in Chromium');
    const started=Date.now();
    await page.evaluate(()=>{
      const id='playwright-realtime-result-'+Date.now();
      window.NexusBinaryShowResultToast({
        id,signal_id:id,result:'WIN_DIRECT',asset:'EUR/USD',direction:'CALL',
        timeframe:'M1',marketMode:'REGULAR',createdAt:Date.now(),resultTimestamp:Date.now()
      });
    });
    const toast=page.locator('#nexusResultToast');
    await toast.waitFor({state:'visible',timeout:1000});
    const elapsed=Date.now()-started;
    const content=await toast.innerText();
    assert.match(content,/WIN DIRETO/i,'the floating result must display the delivered WIN');
    assert.ok(elapsed<=500,'floating result rendered in '+elapsed+'ms; expected <=500ms');
    process.stdout.write('PASS Playwright Chromium: production floating WIN rendered in '+elapsed+'ms after the result event reached the browser.\n');
  }catch(error){
    process.stderr.write(String(error?.stack||error)+'\n');
    process.exitCode=1;
  }finally{
    if(browser)await browser.close();
  }
})();
