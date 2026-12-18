const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {chromium} = require('playwright');
const http = require('node:http');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const port = 8187;
const server = spawn(process.execPath, ['web/server.cjs'], {
  cwd: root,
  env: {...process.env, PORT:String(port)},
  stdio: 'ignore'
});
const get = url => new Promise((resolve,reject) => {
  const req=http.get(url,res=>{res.resume();resolve(res.statusCode||0);});
  req.setTimeout(1000,()=>req.destroy(new Error('server readiness timeout')));
  req.on('error',reject);
});
async function waitReady(){
  const deadline=Date.now()+15000;
  while(Date.now()<deadline){
    try{if(await get('http://127.0.0.1:'+port+'/ready')===200)return;}
    catch(_){}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw new Error('web server did not become ready');
}
(async()=>{
  let browser;
  try{
    await waitReady();
    browser=await chromium.launch({headless:true,args:['--no-sandbox']});
    const page=await browser.newPage();
    await page.goto('http://127.0.0.1:'+port+'/',{waitUntil:'load'});
    if (typeof await page.evaluate(()=>typeof window.NexusBinaryShowResultToast) !== 'string' ||
        await page.evaluate(()=>typeof window.NexusBinaryShowResultToast) !== 'function') {
      await page.addScriptTag({path:path.join(root,'web/app.js')});
    }
    await page.waitForFunction(()=>typeof window.NexusBinaryShowResultToast==='function',undefined,{timeout:10000});
    const started=Date.now();
    await page.evaluate(()=>{
      window.NexusBinaryShowResultToast({
        id:'playwright-realtime-result-'+Date.now(),
        signal_id:'playwright-realtime-result-'+Date.now(),
        result:'WIN_DIRECT',
        asset:'EUR/USD',
        direction:'CALL',
        timeframe:'M1',
        marketMode:'REGULAR',
        createdAt:Date.now(),
        resultTimestamp:Date.now()
      });
    });
    const toast=page.locator('#nexusResultToast');
    await toast.waitFor({state:'visible',timeout:1000});
    const elapsed=Date.now()-started;
    const content=await toast.innerText();
    assert.match(content,/WIN DIRETO/i,'the floating result must display the delivered WIN');
    assert.ok(elapsed<=500,'floating result rendered in '+elapsed+'ms; expected <=500ms');
    process.stdout.write('PASS Playwright: floating WIN appeared in '+elapsed+'ms after the result event was delivered to the browser.\n');
  }catch(error){
    process.stderr.write(String(error?.stack||error)+'\n');
    process.exitCode=1;
  }finally{
    if(browser)await browser.close();
    server.kill('SIGTERM');
  }
})();
