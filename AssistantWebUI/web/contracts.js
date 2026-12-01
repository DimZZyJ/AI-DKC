(function(root){
'use strict';
const state={document:null,result:null,warnings:[],busy:false,status:'Загрузите договор. Замечания появятся в панели справа.',error:false,selected:null};
let ui,openPanel,closePanel;
const el=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;};
function mount(host,open,close){
 openPanel=open;closePanel=close;
 const title=el('h1','Проверка договоров');
 const intro=el('p','Загрузите DOCX или PDF, включая скан. Предварительная проверка ошибок и противоречий, правила ДКС и юридическая экспертиза пока не подключены.','contract-intro');
 const toolbar=el('div',undefined,'contract-toolbar');
 const label=el('label','Загрузить договор','contract-upload');
 const input=el('input');input.type='file';input.accept='.docx,.pdf';input.setAttribute('aria-label','Загрузить договор');label.append(input);
 const filename=el('span','Файл не выбран','contract-file-name');
 const retry=el('button','Повторить проверку','soft');retry.type='button';retry.hidden=true;
 const status=el('div',undefined,'contract-status');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
 const warnings=el('div');const text=el('div',undefined,'contract-document');text.hidden=true;
 const limits=el('p','Пилот: до 5 МБ и 12 000 символов текста. Сканы распознаются автоматически, цифры и реквизиты нужно сверить с оригиналом. Файл не добавляется в общую БЗ. После перезагрузки страницы потребуется загрузить договор заново.','contract-panel-hint');
 toolbar.append(label,filename,retry);host.append(title,intro,toolbar,limits,status,warnings,text);
 ui={host,input,filename,retry,status,warnings,text};
 input.onchange=()=>{const file=input.files[0];input.value='';if(file)load(file);};retry.onclick=run;
 paint();
}
async function post(path,body,timeout){
 const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),timeout);
 try{const res=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller.signal});let data;try{data=await res.json();}catch{throw new Error('Сервис вернул неполный ответ. Повторите проверку.');}if(!res.ok)throw new Error(data.error||'Не удалось выполнить проверку');return data;}
 catch(e){if(e.name==='AbortError')throw new Error('Время ожидания истекло. Попробуйте меньший документ.');throw e;}finally{clearTimeout(timer);}
}
function base64(file){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=()=>reject(new Error('Не удалось прочитать файл'));reader.readAsDataURL(file);});}
async function load(file){
 if(state.busy)return;
 if(!/\.(docx|pdf)$/i.test(file.name)||file.size>5*1024*1024||!file.size){state.status='Выберите DOCX или PDF размером до 5 МБ.';state.error=true;paint();return;}
 state.document=null;state.result=null;state.warnings=[];state.selected=null;state.busy=true;state.error=false;state.status='Читаю договор. Распознавание скана может занять до трёх минут…';ui.filename.textContent=file.name;paint();openPanel();
 try{const data=await post('/api/contracts/extract',{name:file.name,content:await base64(file)},195000);state.document=data.document;state.warnings=data.warnings||[];state.busy=false;await run();}
 catch(e){state.busy=false;state.error=true;state.status=e.message;paint();}
}
async function run(){
 if(state.busy||!state.document)return;
 state.busy=true;state.error=false;state.result=null;state.selected=null;state.status='Проверяю договор. Обычно это занимает до нескольких минут…';paint();openPanel();
 try{const result=await post('/api/contracts/review',{document:state.document},290000);if(!Array.isArray(result.issues)||typeof result.summary!=='string')throw new Error('Получен некорректный результат проверки');
 const blocks=new Map(state.document.blocks.map(b=>[b.id,b]));
 if(result.issues.some(i=>!blocks.has(i.block_id)||typeof i.quote!=='string'||!blocks.get(i.block_id).text.includes(i.quote)))throw new Error('Не удалось подтвердить привязку замечаний к договору');
 state.result=result;state.status=result.issues.length?'Проверка завершена. Замечаний: '+result.issues.length+'. Откройте панель справа.':'Проверка завершена. Модель не вернула подтверждённых замечаний, это не означает отсутствие рисков.';
 }catch(e){state.error=true;state.status=e.message;}finally{state.busy=false;paint();}
}
function paint(){
 if(!ui)return;
 ui.input.disabled=state.busy;ui.retry.hidden=!state.document;ui.retry.disabled=state.busy;ui.status.replaceChildren();if(state.busy)ui.status.append(el('span',undefined,'contract-busy'));ui.status.append(document.createTextNode(state.status));ui.status.dataset.error=String(state.error);
 ui.warnings.replaceChildren(...[...state.warnings,...(state.result?.warnings||[])].map(w=>el('p',w,'contract-warning')));
 ui.text.hidden=!state.document;ui.text.replaceChildren();
 for(const b of state.document?.blocks||[]){const p=el('div',undefined,'contract-block');p.id='contract-'+b.id;p.append(el('small',b.location,'block-location'));const content=el('span',b.text);p.append(content);
 const issues=(state.result?.issues||[]).filter(i=>i.block_id===b.id);
 if(issues.length){p.classList.add('has-issue');p.tabIndex=0;p.setAttribute('role','button');p.setAttribute('aria-label',b.location+', замечаний: '+issues.length);p.onclick=()=>select(issues[0].id,false);p.onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();p.click();}};}
 const selected=state.result?.issues.find(i=>i.id===state.selected&&i.block_id===b.id);
 if(selected){p.classList.add('selected');const offset=b.text.indexOf(selected.quote);if(offset>=0)content.replaceChildren(document.createTextNode(b.text.slice(0,offset)),el('mark',selected.quote),document.createTextNode(b.text.slice(offset+selected.quote.length)));}
 ui.text.append(p);}
 if(!ui.host.hidden&&ui.host.closest('[hidden]')===null)fillPanel();
}
function fillPanel(){
 if(!ui||ui.host.hidden)return;
 const list=document.getElementById('sourcesList');document.getElementById('sourcesHeading').textContent='Замечания к договору';list.replaceChildren();
 if(!state.result){list.append(el('p',state.status,'contract-panel-hint'));return;}
 list.append(el('p',state.result.summary,'contract-summary'));
 list.append(el('p',state.result.scope||'Предварительная проверка текста.','contract-panel-hint'));
 if(!state.result.issues.length)list.append(el('p','Подтверждённых замечаний нет. Проверьте договор вручную.','contract-panel-hint'));
 for(const issue of state.result.issues){const card=el('button',undefined,'contract-issue');card.type='button';card.dataset.issueId=issue.id;card.setAttribute('aria-pressed',String(state.selected===issue.id));
 card.append(el('span',({high:'Высокая важность',medium:'Средняя важность',low:'Низкая важность'})[issue.severity]||'Замечание','issue-severity '+issue.severity),el('h3',issue.title),el('div',issue.location,'issue-location'),el('blockquote',issue.quote),el('p',issue.comment));
 const suggestion=el('p');suggestion.append(el('strong','Предложение: '),document.createTextNode(issue.suggestion));card.append(suggestion);card.onclick=()=>select(issue.id,true);list.append(card);}
}
function select(id,scroll){state.selected=id;paint();openPanel();const issue=state.result?.issues.find(i=>i.id===id);if(scroll&&issue){if(innerWidth<1000)closePanel();document.getElementById('contract-'+issue.block_id)?.scrollIntoView({behavior:'smooth',block:'center'});}else Array.from(document.querySelectorAll('.contract-issue')).find(e=>e.dataset.issueId===id)?.scrollIntoView({block:'nearest'});}
root.ContractUI={mount,fillPanel,refresh:paint};
})(window);
