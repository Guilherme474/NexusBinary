import {createRuntime} from "./core/runtime.js";import {createApiServer} from "./api/server.js";
const runtime=createRuntime();const api=createApiServer(runtime,{port:Number(process.env.PORT||8080)});await api.start();console.log("NEXUS V2 clean API online");
