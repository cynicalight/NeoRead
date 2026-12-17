package neoread

// Shared framing for deliberately broken peers in the transport boundary tests.
const piFixture = `
import {writeSync as writeHello} from 'node:fs';
let route, seq;
function onRPC(lines, receive) {
 lines.on('line', line=>{
 const f=JSON.parse(line);
 if(f.method==='initialize'){
  writeHello(1,JSON.stringify({id:f.id,result:{version:2,capabilities:f.params.capabilities}})+'\n');return;
 }
 if(f.method==='turn/interrupt')return;
 if(f.params){
 const {threadId,turnId,input}=f.params;
 route={threadId,turnId,attemptId:f.id,runId:input.runId};seq=0;
 }
 receive(f);
 });
}
function rpcEvent({type,...event}) {
 const data={...route,...event,seq:++seq,itemId:'fixture-'+seq};
 if(type==='complete')return JSON.stringify({id:route.attemptId,result:data});
 if(type==='error')return JSON.stringify({id:route.attemptId,error:{code:'failed',...data}});
 const method=type==='checkpoint'?'thread/checkpoint':type==='draft'?'item/text/delta':'item/'+type;
 return JSON.stringify({method,id:['tool','checkpoint'].includes(type)?'request-'+seq:undefined,params:data});
}
`
