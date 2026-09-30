"use strict";
const assert = require("node:assert/strict");
const { loginQuotex } = require("./quotex-auth");

function response(status,body,headers={}) {
  return {status,headers:{
    get:name=>headers[name.toLowerCase()] || null,
    getSetCookie:()=>headers["set-cookie"] ? [headers["set-cookie"]] : []
  },text:async()=>body};
}

async function main() {
  const seen=[];
  const replies=[
    response(200,'<script src="/cdn-cgi/challenge-platform/scripts/jsd/api.js"></script>',
      {"set-cookie":"laravel_session=abc; HttpOnly"}),
    response(200,'<input value="csrf-token" name="_token">'),
    response(302,"",{location:"/en/trade","set-cookie":"remember=xyz; HttpOnly"}),
    response(200,'<script>window.settings = {"token":"html-token"};</script>'),
    response(200,JSON.stringify({data:{token:"session-token"}}))
  ];
  const session=await loginQuotex({identifier:"example@example.com",password:"hidden-password",
    fetchImpl:async(url,options)=>{seen.push({url,options});return replies.shift();}});
  assert.equal(session.ssid,"session-token");
  assert.match(session.cookieHeader,/laravel_session=abc/);
  assert.match(session.cookieHeader,/remember=xyz/);
  assert.match(seen[2].options.headers.Cookie,/laravel_session=abc/);
  assert.equal(new URLSearchParams(seen[2].options.body).get("password"),"hidden-password");
  assert.equal(seen[4].url,"https://qxbroker.com/api/v1/cabinets/digest");

  const cases=[
    {responses:[response(403,"Just a moment... __cf_chl")],code:"LOGIN_CHALLENGE"},
    {responses:[response(200,"home",{"cf-mitigated":"challenge"})],code:"LOGIN_CHALLENGE"},
    {responses:[response(200,"home"),response(200,'<input name="_token" value="csrf">'),
      response(200,'<input name="keep_code">')],code:"VERIFICATION_REQUIRED"},
    {responses:[response(302,"",{location:"https://example.com/session"})],code:"LOGIN_REDIRECT_BLOCKED"},
    {responses:[response(200,"home"),response(200,'<input name="_token" value="csrf">'),
      response(200,"Wrong password"),response(401,"unauthorized")],code:"AUTH_FAILED"}
  ];
  for(const item of cases){
    await assert.rejects(loginQuotex({identifier:"test@example.com",password:"hidden-password",
      fetchImpl:async()=>item.responses.shift()}),error=>{
      assert.equal(error.code,item.code);
      assert(!error.message.includes("hidden-password"));
      return true;
    });
  }
  console.log("quotex-auth tests: ok");
}
main().catch(error=>{console.error(error);process.exitCode=1});
