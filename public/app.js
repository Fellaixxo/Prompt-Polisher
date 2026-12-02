var lastPrompt = '';
var fpCache = null;

function toast(m){var t=document.getElementById('toast');t.textContent=m;t.classList.add('show');setTimeout(function(){t.classList.remove('show');},2200);}
function esc(s){return (s==null?'':String(s));}
function setList(id,items){var ul=document.getElementById(id);ul.innerHTML='';(items||[]).forEach(function(x){var li=document.createElement('li');li.textContent=x;ul.appendChild(li);});}
function show(id,on){document.getElementById(id).classList.toggle('hidden',!on);}

function toggleKey(){show('keyBox',document.getElementById('keyBox').classList.contains('hidden'));}
function toggleHow(){show('howBox',document.getElementById('howBox').classList.contains('hidden'));}
function closePaywall(){show('paywallModal',false);show('keyBox',true);}

function seedExample(){
  document.getElementById('roughPrompt').value='I want a 5-tweet thread that explains why small SaaS founders should care about unit economics, in a punchy but credible voice.';
  toast('Example loaded \u2014 hit Polish \u2728');
}

function updateBadge(rem,pro){
  var b=document.getElementById('trialBadge');
  if(pro){b.className='badge pro';b.textContent='Pro: '+rem+' left \ud83d\udc8e';}
  else if(rem===undefined){b.className='badge';b.textContent='Free trial active';}
  else{b.className='badge'+(rem<=0?' zero':'');b.textContent=rem+' free left';}
}

function getTextWidth(t,f){var c=document.createElement('canvas'),x=c.getContext('2d');if(!x)return 0;x.font=f;return x.measureText(t).width;}

function computeFp(){
  if(fpCache)return Promise.resolve(fpCache);
  var p=[];
  try{var c=document.createElement('canvas'),x=c.getContext('2d');if(x){x.textBaseline='alphabetic';x.fillStyle='#f60';x.fillRect(2,2,40,20);x.fillStyle='#069';x.font='16px "Courier New"';x.fillText('PromptPolisher v2',4,18);p.push(c.toDataURL('image/png'));}}catch(e){p.push('nc');}
  try{var g=document.createElement('canvas'),gl=g.getContext('webgl');if(gl){var d=gl.getExtension('WEBGL_debug_renderer_info');if(d){p.push(gl.getParameter(d.UNMASKED_VENDOR_WEBGL));p.push(gl.getParameter(d.UNMASKED_RENDERER_WEBGL));}}}catch(e){p.push('nw');}
  p.push(navigator.hardwareConcurrency||'u');p.push(navigator.language||'u');p.push(new Date().getTimezoneOffset());p.push(screen.width+'x'+screen.height);p.push(window.devicePixelRatio||1);
  var raw=p.join('||'),h=0;
  for(var i=0;i<raw.length;i++){h=((h<<5)-h)+raw.charCodeAt(i);h|=0;}
  fpCache='D-'+Math.abs(h).toString(36);
  return Promise.resolve(fpCache);
}

function copyOut(){
  var v=document.getElementById('polishedOutput').value;if(!v)return;
  var done=function(){toast('Copied to clipboard \u2705');};
  if(navigator.clipboard&&navigator.clipboard.writeText){
    navigator.clipboard.writeText(v).then(done).catch(function(){var t=document.getElementById('polishedOutput');t.select();document.execCommand('copy');done();});
  }else{var t=document.getElementById('polishedOutput');t.select();document.execCommand('copy');done();}
}

function render(d){
  show('resultWrap',true);
  var mb=document.getElementById('metaBar');mb.innerHTML='';
  function chip(k,v){var s=document.createElement('span');s.className='chip';s.innerHTML='<b>'+k+':</b> '+esc(v);mb.appendChild(s);}
  if(d.detected_domain)chip('domain',d.detected_domain);
  if(d.task_type)chip('task',d.task_type);
  if(typeof d.confidence==='number')chip('confidence',Math.round(d.confidence*100)+'%');
  if(d.metadata&&d.metadata.model)chip('model',d.metadata.model.split('/').pop());
  
  var st=d.status||'polished';
  show('polishedSec',!!d.polished_prompt);document.getElementById('polishedOutput').value=d.polished_prompt||'';
  show('clarifySec',st==='needs_clarification'&&(d.clarifying_questions||[]).length>0);setList('clarifyList',d.clarifying_questions);
  show('unsafeSec',st==='unsafe_or_unsupported');document.getElementById('unsafeMsg').textContent=st==='unsafe_or_unsupported'?'This request can\u2019t be safely polished. Try reframing it within safety and professional boundaries.':'';
  show('whySec',(d.why_this_works||[]).length>0);setList('whyList',d.why_this_works);
  show('assumpSec',(d.assumptions||[]).length>0);setList('assumpList',d.assumptions);
  show('upgradeSec',(d.optional_upgrades||[]).length>0);setList('upgradeList',d.optional_upgrades);
  show('safetySec',(d.safety_notes||[]).length>0);setList('safetyList',d.safety_notes);
  
  if(d.remainingPrompts!==undefined)updateBadge(d.remainingPrompts,!!document.getElementById('licenseKey').value.trim());
  var el=document.getElementById('polishedOutput');el.style.height='auto';el.style.height=Math.min(600,el.scrollHeight+20)+'px';
}

function callApi(prompt,context,btnId,spinId,textId){
  var btn=document.getElementById(btnId);btn.disabled=true;document.getElementById(spinId).classList.remove('hidden');document.getElementById(textId).textContent='Polishing...';
  return computeFp().then(function(fp){
    return fetch('/api/v1/polish',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({prompt:prompt,licenseKey:document.getElementById('licenseKey').value.trim(),deviceHash:fp,context:context||''})});
  }).then(function(r){return r.json().then(function(j){return {ok:r.ok,status:r.status,data:j};});})
   .then(function(res){
     if(!res.ok||res.data.error){
       if(res.status===402||res.status===401){document.getElementById('paywallMsg').textContent=res.data.error||'Access limit reached.';show('paywallModal',true);}
       else toast(res.data.error||'Something went wrong.');
       return;
     }
     render(res.data);
   })
   .catch(function(e){toast('Network error: '+e);})
   .finally(function(){btn.disabled=false;document.getElementById(spinId).classList.add('hidden');document.getElementById(textId).textContent=(btnId==='polishBtn'?'Polish Prompt \u2728':'Refine prompt \ud83d\udd01');});
}

function polishPrompt(){
  var p=document.getElementById('roughPrompt').value.trim();
  if(document.getElementById('website').value)return;
  if(!p){toast('Enter a prompt first.');return;}
  lastPrompt=p;
  callApi(p,'','polishBtn','spinner','btnText');
}

function refine(){
  var a=document.getElementById('answers').value.trim();
  callApi(lastPrompt,a,'refineBtn','refineSpin','refineText');
}

// Event Listeners (Replaces inline onclick handlers for strict CSP)
document.addEventListener('DOMContentLoaded', function() {
  updateBadge(undefined);
  document.getElementById('seedBtn').addEventListener('click', seedExample);
  document.getElementById('howBtn').addEventListener('click', toggleHow);
  document.getElementById('polishBtn').addEventListener('click', polishPrompt);
  document.getElementById('copyBtn').addEventListener('click', copyOut);
  document.getElementById('refineBtn').addEventListener('click', refine);
  document.getElementById('keyBtn').addEventListener('click', toggleKey);
  document.getElementById('closePaywallBtn').addEventListener('click', closePaywall);
});
