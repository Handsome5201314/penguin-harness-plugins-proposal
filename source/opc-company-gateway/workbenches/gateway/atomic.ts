import {renameSync,writeFileSync} from "node:fs";
import {randomUUID} from "node:crypto";
/** Keep updates serialized in the calling store. Windows file scanners can briefly hold a handle without FILE_SHARE_DELETE. */
export function atomicJson(file:string,doc:unknown,replace=renameSync){
 const temp=file+"."+randomUUID()+".next";
 writeFileSync(temp,JSON.stringify(doc),{mode:0o600,flag:"wx",flush:true});
 for(let i=0;;i++){
   try{replace(temp,file);return}
   catch(e){
     if(i>=6||!["EPERM","EACCES","EBUSY"].includes((e as NodeJS.ErrnoException).code??""))throw e;
     Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5*2**i);
   }
 }
}
