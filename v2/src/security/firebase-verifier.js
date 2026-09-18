import https from "node:https";import crypto from "node:crypto";
let certs=null,certAt=0;
function getJson(url){return new Promise((resolve,reject)=>https.get(url,r=>{let d="";r.on("data",c=>d+=c);r.on("end",()=>{try{resolve(JSON.parse(d))}catch(e){reject(e)}})}).on("error",reject));}
export async function verifyFirebaseToken(token,{projectId=process.env.FIREBASE_PROJECT_ID||"nexus-binary"}={}){
 if(!token)throw Object.assign(new Error("token_required"),{statusCode:401});const p=String(token).split(".");if(p.length!==3)throw Object.assign(new Error("bad_token"),{statusCode:401});
 const head=JSON.parse(Buffer.from(p[0],"base64url")),body=JSON.parse(Buffer.from(p[1],"base64url"));
 if(!certs||Date.now()-certAt>3600000){certs=await getJson("https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com");certAt=Date.now();}
 const cert=certs[head.kid];if(!cert)throw Object.assign(new Error("bad_kid"),{statusCode:401});const v=crypto.createVerify("RSA-SHA256");v.update(p[0]+"."+p[1]);v.end();if(!v.verify(cert,Buffer.from(p[2],"base64url")))throw Object.assign(new Error("bad_signature"),{statusCode:401});
 const now=Math.floor(Date.now()/1000);if(body.aud!==projectId||body.iss!==`https://securetoken.google.com/${projectId}`||Number(body.exp||0)<=now||!body.sub)throw Object.assign(new Error("bad_claims"),{statusCode:401});return body;
}
