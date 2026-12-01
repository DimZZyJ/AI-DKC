/* Markdown is parsed locally, then sanitized before insertion into the page. */
(function(root){
'use strict';
function render(text){
 const container=document.createElement('div');container.className='answer-text markdown-body';
 if(!root.marked||!root.DOMPurify){container.textContent=text;return container;}
 const html=root.marked.parse(String(text),{gfm:true,breaks:true,async:false});
 const fragment=root.DOMPurify.sanitize(html,{
  RETURN_DOM_FRAGMENT:true,
  ALLOWED_TAGS:['p','br','strong','em','del','h1','h2','h3','h4','h5','h6','ul','ol','li','blockquote','pre','code','hr','table','thead','tbody','tr','th','td','a'],
  ALLOWED_ATTR:['href','title','start','align','colspan','rowspan'],
  ALLOW_DATA_ATTR:false,ALLOW_ARIA_ATTR:false
 });
 container.append(fragment);
 for(const a of container.querySelectorAll('a')){
  const href=a.getAttribute('href');
  try{
   const u=new URL(href,location.href);
   if(!href||!['http:','https:'].includes(u.protocol)){a.removeAttribute('href');continue;}
   a.target='_blank';a.rel='noopener noreferrer';
  }catch{a.removeAttribute('href');}
 }
 for(const table of [...container.querySelectorAll('table')]){
  const scroll=document.createElement('div');scroll.className='markdown-table-scroll';scroll.tabIndex=0;scroll.setAttribute('role','region');scroll.setAttribute('aria-label','Таблица в ответе');table.replaceWith(scroll);scroll.append(table);
 }
 return container;
}
root.MarkdownView={render};
})(window);
