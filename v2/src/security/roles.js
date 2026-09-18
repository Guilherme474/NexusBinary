export const ROLES=Object.freeze({ADMIN:"ADMIN",USER:"USER",COMMERCIAL:"COMMERCIAL"});
export function permissionsFor(role){
  if(role===ROLES.ADMIN)return {viewAdmin:true,deleteHistory:true,manageAccounts:true,commercialAccess:true};
  if(role===ROLES.COMMERCIAL)return {viewAdmin:false,deleteHistory:false,manageAccounts:false,commercialAccess:true};
  return {viewAdmin:false,deleteHistory:false,manageAccounts:false,commercialAccess:false};
}
export function requirePermission(user,permission){
  if(!user||permissionsFor(user.role)[permission]!==true) throw Object.assign(new Error("forbidden"),{statusCode:403});
}
