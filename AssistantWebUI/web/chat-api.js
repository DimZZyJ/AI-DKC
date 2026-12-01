/* n8n Chat Trigger adapter. Source metadata is accepted only when explicitly provided. */
(function(root){
'use strict';
function normalizeSources(sources){
 if(!Array.isArray(sources))return [];
 const seen=new Set();
 return sources.map(source=>{
  if(typeof source==='string')source={name:source};
  if(!source||typeof source!=='object')return null;
  const m=source.metadata||{};
  let name=source.name||source.title||source.filename||source.file||m.filename||m.source||'';
  if(typeof name!=='string')name='';
  name=name.split(/[\\/]/).pop().trim();
  if(/^blob(?::|$)/i.test(name))return null;
  name=name.replace(/^(?:DKC-)?[a-f0-9]{10,64}__?/i,'').replace(/_+$/,'').trim();
  const rawURL=source.url||m.url||'';
  const url=typeof rawURL==='string'&&/^https?:\/\//i.test(rawURL)?rawURL:'';
  if(!name&&!url)return null;
  const page=source.page??m.page??m.loc?.pageNumber;
  const location=source.location||source.section||(page!=null?'Страница '+page:'');
  const excerpt=source.excerpt||source.pageContent||'';
  return {name:name||'Документ',location:typeof location==='string'?location:'',url,excerpt:typeof excerpt==='string'?excerpt.slice(0,2000):''};
 }).filter(source=>{if(!source)return false;const key=JSON.stringify(source);if(seen.has(key))return false;seen.add(key);return true;});
}
function answerWithoutSources(text,sources=[]){
 const names=normalizeSources(sources).map(s=>s.name.replace(/_\([^)]*\)(?:\.[a-z0-9]+)?$/i,'').replace(/\.(?:pdf|docx?|txt)$/i,'').toLowerCase());
 const lines=String(text||'').split('\n');let depth=0;const kept=[];
 for(const line of lines){
  const heading=line.match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*$/);
  const title=(heading?heading[2]:line).replace(/\*\*/g,'').replace(/:\s*$/,'').trim();
  if(/^(?:(?:использованные|используемые)\s+)?(?:источники(?:\s+ответа)?|документы)$|^список\s+(?:источников|документов)$/i.test(title)){depth=heading?heading[1].length:1;continue;}
  if(depth){if(heading&&heading[1].length<=depth)depth=0;else continue;}
  kept.push(line);
 }
 return kept.join('\n').replace(/\[([^\]\n]+)\](?!\()/g,(all,label)=>names.some(name=>label.toLowerCase().startsWith(name))?'':all).replace(/[ \t]+([.,])/g,'$1').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
}
function createParser(onText,onSources=()=>{}){
 let buffer='',text='',ended=false;
 function item(line){
  if(!line.trim())return;
  let data;try{data=JSON.parse(line);}catch{throw new Error('Сервер вернул ответ в неизвестном формате.');}
  if(data.type==='error')throw new Error('Помощник сообщил об ошибке. Попробуйте позже.');
  const sources=data.sources??data.sourceDocuments??data.documents??data.metadata?.sources??data.metadata?.sourceDocuments;
  if(Array.isArray(sources))onSources(normalizeSources(sources));
  if(data.type==='item'&&typeof data.content==='string'){text+=data.content;onText(text);}
  else if(data.type==='end')ended=true;
  else if(!data.type&&typeof data.output==='string'){text+=data.output;onText(text);ended=true;}
 }
 return {push(chunk){buffer+=chunk;if(buffer.length>2000000)throw new Error('Ответ превышает допустимый размер.');let n;while((n=buffer.indexOf('\n'))!==-1){item(buffer.slice(0,n));buffer=buffer.slice(n+1);}},finish(){if(buffer.trim())item(buffer);if(!ended)throw new Error('Соединение прервалось до завершения ответа.');return text;}};
}
async function send(question,sessionId,signal,onText,onSources){
 const response=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'sendMessage',sessionId,chatInput:question}),signal});
 if(!response.ok)throw new Error(response.status===429?'Помощник занят. Попробуйте немного позже.':'Сервис временно недоступен. Попробуйте позже.');
 const parser=createParser(onText,onSources),reader=response.body.getReader(),decoder=new TextDecoder();
 try{while(true){const {done,value}=await reader.read();if(done)break;parser.push(decoder.decode(value,{stream:true}));}parser.push(decoder.decode());return parser.finish();}
 finally{reader.releaseLock();}
}
const api={send,createParser,normalizeSources,answerWithoutSources};root.ChatAPI=api;if(typeof module!=='undefined')module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
