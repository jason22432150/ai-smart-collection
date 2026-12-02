import {handleWebAuth} from '../../lib/web-http-adapter.mjs';
export default defineEventHandler(event=>handleWebAuth(event,'session'));
