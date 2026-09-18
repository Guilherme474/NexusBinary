export class SessionStore{
 #revokedBefore=new Map();
 revoke(uid,at=Date.now()){this.#revokedBefore.set(uid,at);return at;}
 valid(uid,issuedAtMs){return Number(issuedAtMs||0)>Number(this.#revokedBefore.get(uid)||0);}
}
