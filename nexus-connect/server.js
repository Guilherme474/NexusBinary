import http from "node:http";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 8080);
const adminKey = process.env.NEXUS_CONNECT_ADMIN_KEY || "";
const botToken = process.env.TELEGRAM_BOT_TOKEN || "";
const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET || "";

const send = (res, status, body, type="application/json; charset=utf-8") => {
  res.writeHead(status, {"content-type":type,"x-content-type-options":"nosniff","cache-control":"no-store"});
  res.end(type.startsWith("application/json") ? JSON.stringify(body) : body);
};
const readBody = req => new Promise((resolve,reject)=>{
  let data=""; req.on("data",c=>{data+=c; if(data.length>1_000_000) reject(new Error("Payload too large"));});
  req.on("end",()=>resolve(data)); req.on("error",reject);
});
const app = http.createServer(async (req,res)=>{
  const url = new URL(req.url || "/", "http://localhost");
  if (req.method==="GET" && url.pathname==="/health") return send(res,200,{ok:true,service:"Nexus Connect",version:"1.0.0"});
  if (req.method==="GET" && url.pathname==="/api/status") return send(res,200,{service:"Nexus Connect",telegramConfigured:Boolean(botToken&&webhookSecret),databaseConfigured:Boolean(process.env.DATABASE_URL),leadCapture:"opt-in only"});
  if (req.method==="GET" && url.pathname==="/") {
    try { return send(res,200,await readFile(path.join(here,"public/index.html"),"utf8"),"text/html; charset=utf-8"); }
    catch { return send(res,500,{error:"Dashboard unavailable"}); }
  }
  if (req.method==="POST" && url.pathname==="/telegram/webhook") {
    if (!webhookSecret || req.headers["x-telegram-bot-api-secret-token"]!==webhookSecret) return send(res,401,{error:"Unauthorized"});
    if (!botToken) return send(res,503,{error:"Telegram bot is not configured"});
    try {
      const update=JSON.parse(await readBody(req));
      const message=update.message;
      if (message?.text?.trim()==="/start" && message.chat?.id) {
        const response=await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`,{
          method:"POST",headers:{"content-type":"application/json"},
          body:JSON.stringify({chat_id:message.chat.id,text:"Bem-vindo ao Nexus Connect! Sua inscrição foi iniciada voluntariamente. Em breve você receberá as informações da comunidade."})
        });
        if(!response.ok) console.error("Telegram sendMessage failed",response.status);
      }
      return send(res,200,{ok:true});
    } catch { return send(res,400,{error:"Invalid webhook payload"}); }
  }
  if (req.method==="GET" && url.pathname==="/api/admin/overview") {
    if (!adminKey || req.headers.authorization!==`Bearer ${adminKey}`) return send(res,401,{error:"Unauthorized"});
    return send(res,200,{service:"Nexus Connect",databaseConfigured:Boolean(process.env.DATABASE_URL),telegramConfigured:Boolean(botToken&&webhookSecret),note:"CRM persistence is disabled until an isolated database is configured."});
  }
  return send(res,404,{error:"Not found"});
});
app.listen(port,"0.0.0.0",()=>console.log(`Nexus Connect listening on ${port}`));
