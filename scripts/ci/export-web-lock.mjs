// Temporary public CI lockfile transfer; contains dependency metadata only.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const text=JSON.stringify(JSON.parse(readFileSync('package-lock.json','utf8')));
const chunks=text.match(/[\s\S]{1,2000}/g);
console.log('WEB_LOCK_SHA256:'+createHash('sha256').update(text).digest('hex')+':'+chunks.length);
for(let i=0;i<chunks.length;i++)console.log('WEB_LOCK_PART:'+i+':'+chunks[i]);
