export default defineNuxtConfig({
 ssr: false,
 devtools: {enabled:false},
 app:{head:{title:'AI 智慧收藏',htmlAttrs:{lang:'zh-Hant'},meta:[{name:'robots',content:'noindex,nofollow'}]}},
 routeRules:{'/**':{headers:{'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Content-Security-Policy':"frame-ancestors 'none'; base-uri 'self'; form-action 'self'"}}},
 nitro:{preset:'node-server'}
});
