export class UpdateService{
 constructor({currentVersion="2.0.0",android=null}={}){this.currentVersion=currentVersion;this.android=android;}
 metadata(){return {version:this.currentVersion,android:this.android,checkedAt:Date.now()};}
 setAndroid(release){this.android={...release};}
}
