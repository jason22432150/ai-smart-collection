'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {extractArticle}=require('../apps/api/src/source-article.cjs');
const html=(s,extra={})=>extractArticle({body:Buffer.from(s),contentType:'text/html',...extra});
test('semantic article and declared metadata, entities and non-Latin text',()=>{
 const r=html('<html><head><title>備用</title><meta property="og:title" content="研究 &amp; 學習"><meta name="description" content="說明"><meta name="author" content="王小明"><meta property="article:published_time" content="2026-10-01T08:00:00+08:00"></head><body><nav>選單</nav><main><article><h1>研究</h1><p>繁體中文 &amp; &lt;3</p><p>第二段</p></article></main><footer>頁尾</footer></body></html>');
 assert.deepEqual(r.metadata,{title:'研究 & 學習',description:'說明',author:'王小明',publishedAt:'2026-10-01T08:00:00+08:00'});
 assert.equal(r.article,'研究\n繁體中文 & <3\n第二段');
 assert.equal(r.method,'HTML_ARTICLE');assert.equal(r.coverage,'PARTIAL');assert.equal(r.rightsStatus,'UNKNOWN');assert.equal(r.contentTrust,'UNTRUSTED_SOURCE');assert.equal(r.networkEnabled,false);
});
test('excludes executable, hidden, foreign and boilerplate subtrees; does not follow links',()=>{
 const r=html('<article><p>公開文字</p><script>SECRET1</script><style>SECRET2</style><template>SECRET3</template><div hidden>SECRET4</div><div aria-hidden="TRUE">SECRET5</div><div style="display:none">SECRET6</div><svg><text>SECRET7</text></svg><iframe src="http://localhost">SECRET8</iframe><nav>SECRET9</nav><a href="http://127.0.0.1">連結文字</a><!-- SECRET10 --></article>');
 assert.equal(r.article,'公開文字\n連結文字');
 assert.ok(!JSON.stringify(r).includes('SECRET'));
 assert.ok(!JSON.stringify(r).includes('127.0.0.1'));
});
test('ambiguous and missing article fail closed, main fallback explicit',()=>{
 for(const s of ['<p>not declared</p>','<main><article>A</article><article>B</article></main>','<article hidden>A</article>']){
  const r=html(s);assert.equal(r.article,null);assert.equal(r.coverage,'NONE');
 }
 assert.equal(html('<main><p>本文</p></main>').method,'HTML_MAIN');
 const r=html('<head><meta name="author" content="A"><meta name="author" content="B"><meta property="article:published_time" content="2026-02-30"></head><body><p>text</p></body>');
 assert.equal(r.metadata.author,null);assert.equal(r.metadata.publishedAt,null);assert.equal(r.article,null);
});
test('plain text never interpreted as markup and source limits',()=>{
 const r=extractArticle({contentType:'text/plain',body:Buffer.from('第一段\n<script>literal</script>')});
 assert.equal(r.article,'第一段\n<script>literal</script>');assert.equal(r.method,'PLAIN_TEXT');
 const large=html('<article><p>'+ '字'.repeat(65000)+'</p></article>');
 assert.equal(large.truncated,true);assert.ok(large.article.length<=64000);
 assert.throws(()=>html('<article>'+'<div>'.repeat(150)+'x'+'</div>'.repeat(150)+'</article>'),{message:'article_structure_limit'});
 assert.throws(()=>extractArticle({body:Buffer.alloc(1048577),contentType:'text/html'}),{message:'article_input_limit'});
});
test('unsupported types and encoding fail closed',()=>{
 for(const extra of [{contentType:'image/png'},{charset:'big5'}])assert.throws(()=>html('<article>x</article>',extra));
 assert.throws(()=>html('<meta charset="shift_jis"><article>x</article>'),{message:'article_encoding_unsupported'});
 assert.throws(()=>extractArticle({body:Buffer.from([0xc0,0xaf]),contentType:'text/plain'}),{message:'article_encoding_unsupported'});
});
