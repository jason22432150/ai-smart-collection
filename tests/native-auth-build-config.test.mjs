import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nativeAuthConfiguration as read} from '../apps/mobile/src/auth-build-config.ts';
const input={mode:'private',privateOrigin:'https://api.collection.example.net.au',google:'false'};
test('legacy demo and preview remain explicit and private is opt-in',()=>{
 assert.deepEqual(read({}),{kind:'demo',origin:'',google:false});
 assert.deepEqual(read({previewOrigin:'https://example.test'}),{kind:'preview',origin:'https://example.test',google:true});
 assert.deepEqual(read(input),{kind:'private',origin:input.privateOrigin,google:false});
 assert.equal(read({...input,google:'true'}).google,true);
});
test('invalid and ambiguous production settings never select Demo or preview',()=>{
 for(const patch of [{mode:'demo'},{mode:'unknown'},{mode:''},{privateOrigin:''},{privateOrigin:undefined},{google:undefined},{google:'1'},{previewOrigin:'https://example.test'}])assert.equal(read({...input,...patch}).kind,'invalid');
 for(const privateOrigin of ['http://api.company.com','https://api.company.com/','https://api.company.com:8443','https://api.company.com/path','https://api.company.com?x=1','https://user:pass@api.company.com','https://127.0.0.1','https://[::1]','https://api.local','https://api.test','https://api.example.com','https://API.company.com',' https://api.company.com'])assert.equal(read({...input,privateOrigin}).kind,'invalid',privateOrigin);
 assert.equal(read({privateOrigin:input.privateOrigin}).kind,'invalid');
 assert.equal(read({google:'false'}).kind,'invalid');
});
