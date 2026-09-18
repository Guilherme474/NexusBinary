import {createRuntime} from "./core/runtime.js";import {createApiServer} from "./api/server.js";import {IqProvider} from "./feed/iq-provider.js";import {verifyFirebaseToken} from "./security/firebase-verifier.js";
const runtime=createRuntime(),iq=new IqProvider({feed:runtime.feed});
if(process.env.ADMIN_UID&&!runtime.accountStore.get(process.env.ADMIN_UID))runtime.accountStore.create({uid:process.env.ADMIN_UID,email:process.env.ADMIN_EMAIL||"",role:"ADMIN"});const api=createApiServer(runtime,{port:Number(process.env.PORT||8080),verifyToken:verifyFirebaseToken,requireAccess:async user=>runtime.firebaseAccess.allowed(user)});
await api.start();runtime.scheduler.start();if(process.env.IQ_IDENTIFIER&&process.env.IQ_PASSWORD)iq.start().catch(e=>console.error("NEXUS V2 IQ:",e.message));console.log("NEXUS V2 clean API online");
process.on("SIGTERM",async()=>{runtime.scheduler.stop();iq.stop();await api.stop();process.exit(0);});
