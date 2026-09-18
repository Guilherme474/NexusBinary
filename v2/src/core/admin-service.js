export class AdminService{
 constructor({accountStore}){this.accountStore=accountStore;}
 overview(){const accounts=this.accountStore.list();return {registeredTotal:accounts.length,disabled:accounts.filter(x=>x.disabled).length,accounts,updatedAt:Date.now()};}
}
