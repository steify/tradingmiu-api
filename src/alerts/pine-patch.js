/* Correções do motor PineTS 0.13.1 (pinets.min.browser.js), as MESMAS do app: cópia de pinePatchSrc em
   tradingmiu/v5/23p.js — ao mudar lá, copiar para cá (node scripts/sync-pine-patch.js ../tradingmiu). */
'use strict';
function pineTupleFix(src){
  if (typeof src !== "string" || src.indexOf("] =") < 0 && src.indexOf("]=") < 0) return src;
  const L = src.split("\n"), ind = l => (l.match(/^[ \t]*/)[0]).replace(/\t/g, "    ").length, blank = l => /^\s*(\/\/.*)?$/.test(l), add = {};
  for (let i = 0; i < L.length; i++){
    const m = L[i].match(/^([ \t]+)\[\s*([A-Za-z_][\w]*(?:\s*,\s*[A-Za-z_][\w]*)*)\s*\]\s*=(?![=>])/); if (!m) continue;
    const base = ind(L[i]); let j = i + 1, last = i;
    while (j < L.length && (blank(L[j]) || ind(L[j]) > base)){ if (!blank(L[j])) last = j; j++; }
    if (j < L.length && ind(L[j]) >= base) continue;   /* não é a última linha do bloco */
    let k = i - 1; while (k >= 0 && (blank(L[k]) || ind(L[k]) >= base)) k--;
    if (k < 0) continue;
    const h = L[k].replace(/\/\/.*$/, "").trim(), hi = ind(L[k]);
    const fnHead = /=>\s*$/.test(h), ifHead = /^(if|else|switch)\b/.test(h) || /[:]?=\s*(if|switch)\b/.test(h);
    if (!fnHead && !(ifHead && hi > 0)) continue;
    add[last] = m[1] + "[" + m[2].split(",").map(x => x.trim() === "_" ? "na" : x.trim()).join(", ") + "]";
  }
  if (!Object.keys(add).length) return src;
  const out = []; L.forEach((l, i) => { out.push(l); if (add[i]) out.push(add[i]); }); return out.join("\n");
}
function pinePatchSrc(src){
  const A = 'P=`${me}_prevIdx`;if(t.cache[me]){', B = 't.cache[me]={pineTS:qr,context:Tt,dataVersion:t.dataVersion};';
  if (!src.includes(A) || !src.includes(B)){ console.info("[pine] reaproveitamento do request.security indisponível nesta versão do PineTS"); return src; }
  /* comprimento fracionário (ex.: HMA oficial: ta.wma(src, length/2) com length 9 → 4,5): o TradingView trunca para inteiro (4);
     o PineTS devolvia na. Trunca o 2º argumento (comprimento) das funções ta.* de período. */
  { const TN = "sma ema rma wma vwma stdev dev variance rsi roc change cci linreg cmo mfi alma highest lowest".split(" "), cuts = [];
    TN.forEach(n => { const k = "`" + n + "_${", i = src.indexOf(k); if (i < 0) return; const w = src.slice(Math.max(0, i - 400), i), f = w.lastIndexOf("return(e,i"); if (f < 0) return;
      const re = /([a-zA-Z_$]{1,2})=([a-zA-Z_$]{1,2})\.from\(i\)\.get\(0\)/g; let m, last = null; const seg = w.slice(f); while ((m = re.exec(seg))) last = m; if (!last) return;
      cuts.push([Math.max(0, i - 400) + f + last.index, last[0], last[1] + "=__tmI(" + last[2] + ".from(i).get(0))"]); });
    cuts.sort((a, b) => b[0] - a[0]).forEach(([at, a, b]) => { if (src.substr(at, a.length) === a) src = src.slice(0, at) + b + src.slice(at + a.length); });
    if (cuts.length) src = 'var __tmI=v=>typeof v==="number"&&isFinite(v)?Math.trunc(v):v;\n' + src; }
  /* modo ao vivo (stream/updateTail): ao refazer a última vela, os parâmetros guardados em listas simples (p.ex. o valor
     devolvido por request.security) não eram retirados — cresciam uma posição por atualização e quem lia pela posição da vela
     continuava vendo o valor antigo (RSI de outro ativo "congelado" até a vela seguinte). Retira a última posição junto. */
  { const U0 = 'n?(this._restoreVarState(e,n),this._popLastBar(e))', M0 = 'this._restoreVarState(a,l),Array.isArray(a.result)';
    if (src.includes(U0) && src.includes(M0)){
      src = src.replace(U0, 'n?(this._restoreVarState(e,n),__tmPopP(e),this._popLastBar(e))').replace(M0, 'this._restoreVarState(a,l),__tmPopP(a),Array.isArray(a.result)');
      src = 'var __tmPopP=e=>{const f=c=>{if(c&&c.params)for(const k in c.params){const o=c.params[k];if(Array.isArray(o)&&o.length)o.pop();}};f(e);if(e.lctx)e.lctx.forEach(f);};\n' + src; } }
  /* str.tostring(x, "0.1") (padrão vindo de str.tostring(syminfo.mintick), comum em scripts de alerta): o TradingView, quando
     não há 0/# depois do ponto, escreve o inteiro e o resto do padrão como texto (BTC 70141 → "70141.1"); o PineTS perdia o
     ponto ("700861"). Para "0.01", "0.001" os dois já davam o mesmo (1985.9 + "1"). */
  { const T0 = 'return i==="percent"?fr(e,"0.00","halfUp")+"%":i==="volume"?Ff(e):fr(e,i,"halfUp")}';
    if (src.includes(T0)){ src = src.replace(T0, 'return i==="percent"?fr(e,"0.00","halfUp")+"%":i==="volume"?Ff(e):__tmFmt(fr,e,i)}');
      src = 'var __tmFmt=(fr,e,i)=>{if(typeof i==="string"){const k=i.indexOf(".");if(k>=0&&!/[0#]/.test(i.slice(k+1))&&/^[0#,]*$/.test(i.slice(0,k)))return fr(e,i.slice(0,k)||"0","halfUp")+i.slice(k);}return fr(e,i,"halfUp");};\n' + src; } }
  /* matrix.new<float>(0, 13): o PineTS esquecia as 13 colunas com 0 linhas e o add_row() criava linhas vazias (Seasonality
     dava "matrix has 0 columns"); guarda as colunas pedidas e usa no add_row/columns enquanto a matriz estiver vazia */
  { const A1 = 'this.matrix=[],e>0&&i>0)for(let s=0;s<e;s++)this.matrix.push(Array(i).fill(r));', A2 = 'const a=n>0?e.matrix[0].length:s.length,o=i!==void 0?i:n,l=[];', A3 = 'function tm(t){return e=>e.matrix.length===0?0:e.matrix[0].length}';
    if (src.includes(A1) && src.includes(A2) && src.includes(A3))
      src = src.replace(A1, 'this.matrix=[],this.__cols=i>0?i:0,e>0&&i>0)for(let s=0;s<e;s++)this.matrix.push(Array(i).fill(r));')
               .replace(A2, 'const a=n>0?e.matrix[0].length:Math.max(s.length,e.__cols||0),o=i!==void 0?i:n,l=[];')
               .replace(A3, 'function tm(t){return e=>e.matrix.length===0?(e.__cols||0):e.matrix[0].length}');
    else console.info("[pine] correção do matrix.new(0, n) indisponível nesta versão do PineTS"); }
  /* [a, b] = f(...) dentro de um ramo de switch (ou de um "x = if ...") ficava sem traduzir: os nomes de fora ("a", "close"...)
     davam "Undeclared identifier" e o request.security nem era aguardado (ex.: ta.requestUpAndDownVolume do Net volume).
     Usa a mesma tradução de quando o [a, b] = ... está fora do ramo. */
  { const D = 'if(l&&l.type!=="FunctionDeclaration"&&!(l.type==="ArrowFunctionExpression"&&l.start===0)){o.init=';
    const D2 = 'arguments:[o.init,{type:"Literal",value:o.id.elements.length}],_transformed:!0},property:{type:"Literal",value:0},computed:!0};return}';
    if (src.includes(D) && src.includes(D2)) src = src.replace(D2, 'arguments:[o.init,{type:"Literal",value:o.id.elements.length}]},property:{type:"Literal",value:0},computed:!0};return}')
      .replace('toTuple(e,i){return Array.isArray(e)', 'toTuple(e,i){if(e instanceof y)e=e.get(0);if(i instanceof y)i=i.get(0);return Array.isArray(e)'); else console.info("[pine] correção do [a, b] = ... dentro de switch indisponível nesta versão do PineTS"); }
  /* request.currency_rate(moeda, "") (currency.NONE = sem conversão) devolvia na; no TradingView é 1 (24-hour volume) */
  { const C = 'return typeof i=="string"&&i!==""&&i.toUpperCase()===String(r).toUpperCase()?1:Mi(t,"currency_rate")';
    if (src.includes(C)) src = src.replace(C, 'return r===""||r==null||typeof i=="string"&&i!==""&&i.toUpperCase()===String(r).toUpperCase()?1:Mi(t,"currency_rate")'); }
  /* timeframe.main_period dentro de um request.security devolvia o tempo gráfico pedido, não o do gráfico (o Net volume
     zerava a soma a cada vela de 1 min em vez de a cada vela do gráfico). Guarda o tempo gráfico principal no contexto. */
  { const M1 = 'markAsSecondary(e){this._isSecondaryContext=!0,', M2 = 'n.importResolver=this._importResolver,', M3 = 'get main_period(){return this.periodString}';
    if (src.includes(M1) && src.includes(M2) && src.includes(M3))
      src = src.replace(M1, M1 + 'this.__mainTf=e&&(e.__mainTf||e.timeframe),').replace(M2, M2 + 'n.__mainTf=this.__mainTf,')
               .replace(M3, 'get main_period(){const m=this.context.__mainTf;if(m){const c=Ge(m);if(c)return dr(c,this.context.pineVersion>=6)}return this.periodString}');
    else console.info("[pine] correção do timeframe.main_period indisponível nesta versão do PineTS"); }
  /* [a, b] = f(...) como ÚLTIMA linha de uma função (ou de um if/else/switch dentro dela): no Pine a função devolve a tupla;
     o PineTS perdia o valor (ex.: requestData do Multi Alerts RSI → tabela toda NaN). O código Pine (script e bibliotecas)
     passa por __tmPineFix, que repete a tupla na linha seguinte. */
  { const Y = 'function Yo(t,e={}){', R = 'setImportResolver(e){this._importResolver=e==null?null:il(e)}';
    if (src.includes(Y) && src.includes(R)){
      src = src.replace(Y, Y + 't=__tmPineFix(t);')
               .replace(R, 'setImportResolver(e){this._importResolver=e==null?null:il((p,i)=>{const r=e(p,i);return r&&typeof r.then=="function"?r.then(x=>__tmPineFix(x)):__tmPineFix(r)})}');
      src = 'var __tmPineFix=' + pineTupleFix.toString() + ';\n' + src;
    } else console.info("[pine] correção da tupla no fim da função indisponível nesta versão do PineTS"); }
  /* dentro do contexto secundário o request.security só devolve a expressão: pula a leitura dos argumentos (era ~¼ do tempo) */
  const F = 'function Vg(t){return async(...e)=>{const i=[],r=Og(e,i),n=ye(r,gc,Rg)';
  if (src.includes(F)) src = src.replace(F, 'function Vg(t){return async(...e)=>{if(t.isSecondaryContext&&e.length>=3&&Na(e[2])){const Re=Ta(e[2][0]);return Array.isArray(Re)?[Re]:Re}const i=[],r=Og(e,i),n=ye(r,gc,Rg)');
  /* com vários pedaços (um por chamada), roda primeiro o maior: costuma conter as outras expressões e evita outro contexto
     no mesmo tempo; se não tiver a expressão pedida, roda o pedaço dela (como antes) */
  const R = 'async function _c(t,e,i){const r=typeof i=="string"?i:"",n=r.match(/p\\d+$/)?.[0]??r,s=t._ltfTruncatedBodies?.[n];return e.runPretranspiled(s??t.transpiledFn,t.inputs)}';
  if (src.includes(R)) src = src.replace(R, 'async function _c(t,e,i){const r=typeof i=="string"?i:"",n=r.match(/p\\d+$/)?.[0]??r,s=t._ltfTruncatedBodies?.[n];const B=t._ltfTruncatedBodies;if(s&&B){if(t.__tmBig===void 0){let bk=null,bl=-1;for(const k in B){const l=String(B[k]).length;if(l>bl){bl=l;bk=k}}t.__tmBig=bk}const bs=B[t.__tmBig];if(bs&&bs!==s){const c=await e.runPretranspiled(bs,t.inputs);if(c&&c.params&&c.params[i]!==void 0)return c}}return e.runPretranspiled(s??t.transpiledFn,t.inputs)}');
  else console.info("[pine] pedaço maior do request.security indisponível nesta versão do PineTS");
  return src.replace(A, 'P=`${me}_prevIdx`,__sh=`__sh_${g}_${_}_${L}`;if(!t.cache[me]&&t.cache[__sh]){const __h=t.cache[__sh].find(x=>x.context&&x.context.params&&x.context.params[E]!==void 0);if(__h)t.cache[me]=__h}if(t.cache[me]){')
            .replace(B, B + 'if(Tt&&Tt.params)(t.cache[__sh]=t.cache[__sh]||[]).push(t.cache[me]);');
}
module.exports = { pinePatchSrc };
