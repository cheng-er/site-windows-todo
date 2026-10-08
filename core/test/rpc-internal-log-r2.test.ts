import {test} from 'node:test';import assert from 'node:assert/strict';
import {makeHarness} from './helpers.ts';
import {RpcError} from '../src/rpc.ts';
import {DomainError} from '../src/domain/item.ts';
const RAW='INTERNAL ENGLISH RAW SQLITE_DIAGNOSTIC_143B';
for(const [name,error] of [['native',new Error(RAW)],['RpcError',new RpcError('INTERNAL',RAW)],['DomainError',new DomainError('INTERNAL',RAW)]] as const){
 test(`I5 ${name} INTERNAL 原文留日志`,()=>{const h=makeHarness(),logs:unknown[][]=[];const old=console.error;console.error=(...args)=>logs.push(args);let thrown:unknown;try{h.svc.list=()=>{throw error};try{h.rpc.dispatch('items.list',{})}catch(e){thrown=e}}finally{console.error=old;h.db.close()};const logged=logs.map(args=>args.map(x=>String(x)).join(' ')).join('\n');console.log(JSON.stringify({name,message:String(thrown),logged}));assert.ok(logged.includes(RAW),'原文必须进日志');assert.ok(!String(thrown).includes(RAW),'INTERNAL原文不许返回界面')});
}
