
const STATIC_DEMO = {
  before: "write a blog post about coffee",
  after: "## Role\nExpert Content Strategist specializing in lifestyle and beverage niches.\n\n## Objective\nCraft a high-engagement, SEO-optimized blog post about coffee culture.\n\n## Context\nTarget audience: Millennial coffee enthusiasts. Tone: Warm, authoritative, yet accessible. Avoid generic 'coffee is good' tropes.\n\n## Task Workflow\n1. Hook: Start with a sensory description of the brewing process.\n2. Body: Discuss the shift from commodity to craft coffee.\n3. Conclusion: Call to action for readers to try a new brewing method.\n\n## Output Contract\n800 words, H2/H3 headers, bullet points for brewing tips."
};
var lastPrompt = '';
var turnstileToken = null;

function onTurnstileSuccess(token){ turnstileToken = token; }
window.onTurnstileSuccess = onTurnstileSuccess;

function getTurnstileToken(){
  return new Promise(function(resolve, reject){
    if(!window.turnstile){ reject(new Error('Verification not loaded')); return; }
    var settled=false;
    var onSuccess=function(token){ if(settled)return; settled=true; turnstileToken=token; resolve(token); };
    var onError=function(){ if(settled)return; settled=true; reject(new Error('Verification failed')); };
    window.onTurnstileSuccess = onSuccess;
    try{
      window.turnstile.execute('#turnstile-container', { callback:onSuccess, error:onError });
    }catch(e){
      try{ window.turnstile.execute('turnstile-container'); }catch(e2){ reject(e2); }
    }
    setTimeout(function(){ if(!settled){ settled=true; reject(new Error('Verification timed out')); } }, 8000);
  });
}

function toast(m){var t=document.getElementById('toast');t.textContent=m;t.classList.add('show');setTimeout(function(){t.classList.remove('show');},2200);}
function esc(s){return (s==null?'':String(s));}
function setList(id,items){var ul=document.getElementById(id);ul.innerHTML='';(items||[]).forEach(function(x){var li=document.createElement('li');li.textContent=x;ul.appendChild(li);});}
function show(id,on){document.getElementById(id).classList.toggle('hidden',!on);}
function toggleKey(){show('keyBox',document.getElementById('keyBox').classList.contains('hidden'));}
function toggleHow(){show('howBox',document.getElementById('howBox').classList.contains('hidden'));}
function closePaywall(){show('paywallModal',false);show('keyBox',true);}
function seedExample(){document.getElementById('roughPrompt').value='I want a 5-tweet thread that explains why small SaaS founders should care about unit economics, in a punchy but credible voice.';toast('Example loaded \u2014 hit Polish \u2728');}
function updateTrialUI(days, prompts, isPro) {
  var prog = document.getElementById('trialProgress');
  var fill = document.getElementById('progressFill');
  var txt = document.getElementById('progressText');
  var badge = document.getElementById('trialBadge');
  if (isPro) { prog.classList.add('hidden'); badge.className='badge pro'; badge.textContent='Pro: '+prompts+' left \ud83d\udc8e'; return; }
  if (days === undefined) { prog.classList.add('hidden'); badge.className='badge'; badge.textContent='Free trial active'; return; }
  prog.classList.remove('hidden');
  var dayNum = 22 - days; 
  var pct = Math.max(0, Math.min(100, ((21 - days) / 21) * 100));
  fill.style.width = pct + '%';
  if (days <= 3) {
    prog.classList.add('urgency');
    txt.innerHTML = '<span>\u26a0\ufe0f Only ' + days + ' days left in trial!</span><span>' + prompts + ' prompt' + (prompts!==1?'s':'') + ' left today</span>';
    badge.className='badge zero'; badge.textContent='\u26a0\ufe0f ' + days + ' days left';
  } else {
    prog.classList.remove('urgency');
    txt.innerHTML = '<span>Day ' + dayNum + ' of 21</span><span>' + prompts + ' prompt' + (prompts!==1?'s':'') + ' left today</span>';
    badge.className='badge'; badge.textContent='Day ' + dayNum + ' of 21';
  }
}
function updateBadge(rem,pro){ /* deprecated, use updateTrialUI */ }
function copyOut(){var v=document.getElementById('polishedOutput').value;if(!v)return;var done=function(){toast('Copied to clipboard \u2705');};if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(v).then(done).catch(function(){var t=document.getElementById('polishedOutput');t.select();document.execCommand('copy');done();});}else{var t=document.getElementById('polishedOutput');t.select();document.execCommand('copy');done();}}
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
  updateTrialUI(d.days_remaining, d.remainingPrompts, !!document.getElementById('licenseKey').value.trim());
  var el=document.getElementById('polishedOutput');el.style.height='auto';el.style.height=Math.min(600,el.scrollHeight+20)+'px';
}
function resetBtn(btnId,spinId,textId){var btn=document.getElementById(btnId);btn.disabled=false;document.getElementById(spinId).classList.add('hidden');document.getElementById(textId).textContent=(btnId==='polishBtn'?'Polish Prompt \u2728':'Refine prompt \ud83d\udd01');}
async function callApi(prompt,context,btnId,spinId,textId){
  var btn=document.getElementById(btnId);btn.disabled=true;document.getElementById(spinId).classList.remove('hidden');document.getElementById(textId).textContent='Polishing...';
  var licenseKey=document.getElementById('licenseKey').value.trim();
  var token=null;
  if(!licenseKey){
    try{ token=await getTurnstileToken(); }
    catch(err){ toast(err.message||'Human verification required.'); resetBtn(btnId,spinId,textId); return; }
  }
  fetch('/api/v1/polish',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({prompt:prompt,licenseKey:licenseKey,context:context||'',turnstileToken:token})})
   .then(function(r){return r.json().then(function(j){return {ok:r.ok,status:r.status,data:j};});})
   .then(function(res){
     if(!res.ok||res.data.error){
       if(res.status===402||res.status===401){document.getElementById('paywallMsg').textContent=res.data.error||'Access limit reached.';show('paywallModal',true);}
       else toast(res.data.error||'Something went wrong.');
       return;
     }
     render(res.data);
     if(window.turnstile){ try{ window.turnstile.reset('#turnstile-container'); }catch(e){} }
     turnstileToken=null;
   })
   .catch(function(e){toast('Network error: '+e);})
   .finally(function(){resetBtn(btnId,spinId,textId);});
}
function polishPrompt(){var p=document.getElementById('roughPrompt').value.trim();if(document.getElementById('website').value)return;if(!p){toast('Enter a prompt first.');return;}lastPrompt=p;callApi(p,'','polishBtn','spinner','btnText');}
function refine(){var a=document.getElementById('answers').value.trim();callApi(lastPrompt,a,'refineBtn','refineSpin','refineText');}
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

document.addEventListener('DOMContentLoaded', function () {
  var g = document.getElementById('gateSubmitBtn');
  if (g) g.addEventListener('click', function () { submitEmail(document.getElementById('gateEmail').value); });
});

// Phase 6: Static Demo Logic
document.getElementById('demoBtn').addEventListener('click', function() {
  document.getElementById('demoAfter').value = STATIC_DEMO.after;
  document.getElementById('demoModal').classList.remove('hidden');
});
document.getElementById('closeDemoBtn').addEventListener('click', function() {
  document.getElementById('demoModal').classList.add('hidden');
});
