export function ok(data){return {ok:true,schemaVersion:2,data};}
export function fail(code,message){return {ok:false,schemaVersion:2,error:{code,message}};}
export function historyResponse(page){return ok({scope:page.scope,date:page.date,offset:page.offset,limit:page.limit,total:page.total,hasMore:page.hasMore,stats:page.stats,rows:page.rows});}
