import {readFile,appendFile} from 'node:fs/promises';
import {meaningful,ruleTriage,cleanOutput,requestAI,transitionLabels,trustedBot,marker,reservationCount,isAuthorized,elapsedDays} from './core.mjs';
import {contentRisk, historyRisk, held, holdLabels, eligibleCandidate} from './screen.mjs';
const cfg=JSON.parse(await readFile(new URL('../bot-config.json',import.meta.url),'utf8'));
const labels=JSON.parse(await readFile(new URL('../labels.json',import.meta.url),'utf8'));
const event=JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH,'utf8'));
const kind=process.env.GITHUB_EVENT_NAME,repo=process.env.GITHUB_REPOSITORY;
if(!/^[\w.-]+\/[\w.-]+$/.test(repo||'')||!process.env.GITHUB_TOKEN)throw new Error('Missing GitHub context');
const root='https://api.github.com/repos/'+repo;
const mode=process.env.SGS_AI_MODE||cfg.ai.mode, model=process.env.OPENAI_MODEL||cfg.ai.model;
const now=()=>Date.now(),names=i=>(i.labels||[]).map(x=>x.name),waiting=['Waiting for Response','Missing Information','Response Received','No Response'];
const log=s=>console.log(String(s).replace(/[\r\n]/g,' '));
async function api(path,method='GET',body){
 const r=await fetch(root+path,{method,headers:{Authorization:'Bearer '+process.env.GITHUB_TOKEN,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2026-03-10','Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(20000),redirect:'error'});
 if(!r.ok)throw Object.assign(new Error('GitHub API '+method+' failed: '+r.status),{status:r.status});
 return r.status===204?null:r.json();
}
async function all(path,cap=50){const out=[];for(let page=1;page<=cap;page++){const a=await api(path+(path.includes('?')?'&':'?')+'per_page=100&page='+page);if(!Array.isArray(a))throw new Error('Expected collection');out.push(...a);if(a.length<100)return out;}throw new Error('Pagination safety limit reached');}
const get=n=>api('/issues/'+n),comments=n=>all('/issues/'+n+'/comments');
const patch=(n,body)=>api('/issues/'+n,'PATCH',body);
async function add(n,items){if(items.length)await api('/issues/'+n+'/labels','POST',{labels:[...new Set(items)]});}
async function remove(n,items){const present=names(await get(n));for(const l of [...new Set(items)])if(present.includes(l)){try{await api('/issues/'+n+'/labels/'+encodeURIComponent(l),'DELETE');}catch(e){if(e.status!==404)throw e;}}}
const comment=(n,body)=>api('/issues/'+n+'/comments','POST',{body});
const updateComment=(id,body)=>api('/issues/comments/'+id,'PATCH',{body});
async function once(n,key,body){const tag='<!-- sgs:once '+key+' -->';if(!(await comments(n)).some(c=>trustedBot(c)&&c.body.startsWith(tag)))await comment(n,tag+'\n'+body);}
async function authorized(login){if(!login)return false;try{return isAuthorized((await api('/collaborators/'+encodeURIComponent(login)+'/permission')).permission);}catch(e){if([403,404].includes(e.status))return false;throw e;}}
async function summary(text){if(process.env.GITHUB_STEP_SUMMARY)await appendFile(process.env.GITHUB_STEP_SUMMARY,text+'\n');}
async function syncLabels(){
 const existing=await all('/labels');
 for(const item of labels){
  const old=existing.find(x=>x.name.toLowerCase()===item.name.toLowerCase()||(item.name==="Won't Fix"&&x.name==="wontfix"));
  if(!old){await api('/labels','POST',item);continue;}
  if(old.name!==item.name||old.color.toUpperCase()!==item.color||old.description!==item.description)await api('/labels/'+encodeURIComponent(old.name),'PATCH',{new_name:item.name,color:item.color,description:item.description});
 }
}
function ruleReply(r){return 'Thank you for your '+(r.isFeature?'suggestion':'report')+'! It is awaiting maintainer review.'+(r.missing.length?'\n\nPlease provide the following information if available:\n'+r.missing.map(x=>'- '+x).join('\n'):'')+'\n\nPlease keep any additional information in this issue.';}
function aiReply(r,a){return ruleReply(r)+'\n\n**AI-assisted preliminary analysis (not a confirmed diagnosis)**\n\n'+a.summary+(a.questions.length?'\n\nAdditional questions:\n'+a.questions.map(x=>'- '+x).join('\n'):'')+(a.duplicates.length?'\n\nPotentially related reports: '+a.duplicates.map(n=>'#'+n).join(', ')+'. A maintainer will verify whether these are duplicates.':'')+'\n\nSuggested priority: '+a.priority+'.';}
function hasInitial(c){return trustedBot(c)&&(c.body.startsWith('<!-- sgs:once initial-triage -->')||c.body.startsWith('<!-- sgs:analysis ')&&c.body.includes('<!-- sgs:initial -->'));}
async function reportStatus(n, reason, responseModel) {
 const label = n ? 'SGS triage #'+n : 'SGS synthetic AI check';
 const line = label+' · '+reason+(responseModel?' · response model '+responseModel:'');
 log(line);
 await summary(line);
}

async function historyCheck(issue) {
 const start = Date.parse(issue.created_at) - 86_400_000;
 if (!Number.isFinite(start) || !issue.user?.login) return 'history-unavailable';
 const params = new URLSearchParams({creator:issue.user.login, state:'all', sort:'created',
  direction:'desc', since:new Date(start).toISOString(), per_page:'100'});
 try {
  const history = await api('/issues?'+params);
  return historyRisk(issue, history, cfg.moderation);
 } catch {
  return 'history-unavailable';
 }
}

function decided(issue) {
 return names(issue).some(l => [...cfg.statuses, ...cfg.outcomes, ...cfg.priorities].includes(l) && l!=='Needs Triage');
}

async function hold(issue, reason) {
 const n = issue.number;
 const fresh = await get(n);
 if (fresh.state!=='open' || fresh.pull_request || fresh.title!==issue.title || fresh.body!==issue.body) {
  await reportStatus(n, 'superseded');
  return;
 }
 const wanted = holdLabels(reason);
 await add(n, wanted.filter(l => !names(fresh).includes(l)));
 // Only clear automatic classifications on reports without maintainer decisions.
 if (!decided(fresh)) {
  const auto = [...ruleTriage(fresh,cfg).labels, 'Needs Triage', ...waiting, 'Reopen Requested'];
  await remove(n, auto);
 }
 await reportStatus(n,'hold-'+reason);
}

async function candidates(issue){
 const list=await api('/issues?state=all&sort=updated&direction=desc&per_page=100');
 return list.filter(x=>eligibleCandidate(x,issue,cfg)).slice(0,cfg.ai.maxCandidates);
}

function skipAI(issue, result) {
 if (held(issue)) return 'held';
 if (!result.consent) return 'no-consent';
 if (names(issue).includes('AI Disabled')) return 'issue-disabled';
 if (!cfg.ai.enabled || !['hybrid','review'].includes(mode)) return 'disabled';
 if (!process.env.OPENAI_API_KEY) return 'no-key';
 if (result.missing.length) return 'missing-information';
 return null;
}

async function aiTriage(issue,result,cs,purpose='analyze',initial=false){
 const n=issue.number, base=ruleReply(result);
 let reason=skipAI(issue,result),reservation=null,tag='',responseModel;
 const current = fresh => fresh.state===issue.state && fresh.title===issue.title &&
   fresh.body===issue.body && !skipAI(fresh,ruleTriage(fresh,cfg));
 if(!reason){
  try{
   const previous=cs.map(c=>marker(c,'analysis')).filter(Boolean).sort((a,b)=>b.time-a.time)[0];
   if(previous&&now()-previous.time<cfg.ai.cooldownMinutes*60000)reason='cooldown';
   else{
    const day=Date.parse(new Date().toISOString().slice(0,10)+'T00:00:00Z');
    const repoComments=await all('/issues/comments?since='+encodeURIComponent(new Date(day).toISOString())+'&sort=updated&direction=desc',30);
    const amount=cfg.ai.maxRetries+1;
    if(reservationCount(repoComments,day)+amount>cfg.ai.dailyRequestLimit)reason='daily-limit';
    else{
     const shortlist=await candidates(issue);
     tag='<!-- sgs:analysis '+now()+' '+amount+' -->'+(initial?'\n<!-- sgs:initial -->':'');
     reservation=await comment(n,tag+'\n'+(initial?base:'Maintainer-requested analysis is in progress.'));
     const fresh=await get(n);
     if(!current(fresh))reason='issue-changed';
     else{
      const outcome=await requestAI({cfg,key:process.env.OPENAI_API_KEY,model,issue:fresh,candidates:shortlist,mode:purpose});
      responseModel=outcome.responseModel;
      reason=outcome.reason;
      const latest=await get(n);
      if(!current(latest))reason='issue-changed';
      else if(reason==='ai-spam'){
       await hold(latest,reason);
       await updateComment(reservation.id,tag+'\nThis submission is awaiting manual review.');
       await reportStatus(n,reason,responseModel);
       return;
      }
      else if(outcome.result){
       const ai=outcome.result,review=mode==='review'||['summarize','diagnose','reply','duplicates'].includes(purpose);
       if(review){await summary('## AI review for #'+n+'\n\n'+aiReply(result,ai));await updateComment(reservation.id,tag+'\n'+(initial?base:'The requested AI review is available in the Actions run summary.'));await add(n,['AI Reviewed']);}
       else{
        await add(n,['AI Reviewed',...ai.categories,...(ai.duplicates.length?['Potential Duplicate']:[]),...(ai.potentialRegression?['Potential Regression']:[])]);
        if(ai.questions.length&&initial){await add(n,['Missing Information','Waiting for Response']);}
        await updateComment(reservation.id,tag+'\n'+aiReply(result,ai));
       }
       await reportStatus(n,'ai-reviewed',responseModel);
       return;
      }
     }
    }
   }
  }catch(e){reason='analysis-unavailable';log('AI fallback: '+(e.status||'processing error'));}
 }
 await reportStatus(n,reason,responseModel);
 if(reservation || ['no-key','analysis-unavailable','daily-limit'].includes(reason)) {
  if(reason!=='issue-changed')await add(n,['Needs Manual Review']);
  if(!['low-confidence','unclear','issue-changed'].includes(reason))log('::warning::AI fallback for #'+n+' ('+reason+')');
 }
 if(reservation){
  const fallback=reason==='issue-changed'?'The report changed during review. No analysis was published.':
   initial?base:'AI analysis is unavailable. The existing rule-based triage remains in effect.';
  await updateComment(reservation.id,tag+'\n'+fallback);
  return;
 }
 if(initial)await once(n,'initial-triage',base);
}

async function triage(issue, approved=false){
 if(issue.pull_request||issue.state!=='open'||held(issue))return;
 const n=issue.number;
 const cs=issue.comments===0?[]:await comments(n);
 const alreadyTriaged=cs.some(hasInitial);
 if(!approved){
  if(alreadyTriaged)return;
  const reason=contentRisk(issue) || await historyCheck(issue);
  if(reason)return hold(issue,reason);
 }
 const r=ruleTriage(issue,cfg);
 await add(n,[...r.labels,...(!names(issue).some(l=>cfg.statuses.includes(l)||cfg.outcomes.includes(l))?['Needs Triage']:[])]);
 if(r.missing.length)await add(n,['Missing Information','Waiting for Response']);
 if(!alreadyTriaged)await aiTriage(issue,r,cs,'analyze',true);
}
async function choose(n,label,reason='',target=null,stamp=''){
 const issue=await get(n),current=names(issue);
 if(![...cfg.statuses,...cfg.outcomes,...cfg.priorities].includes(label))return;
 if(label==='Duplicate'){
  if(!target){await once(n,'duplicate-target-'+(stamp||issue.updated_at.replace(/\W/g,'')),'Use the maintainer command /duplicate #NUMBER to link the original issue before closing.');return;}
  if(!Number.isSafeInteger(target)||target===n||target<1)return;
  const original=await get(target);if(original.pull_request||original.number!==target||names(original).includes('Duplicate'))return;
  if(issue.state==='open')await patch(n,{state:'closed',state_reason:'duplicate',duplicate_issue_id:original.id});
 }
 const next=transitionLabels(current,label,cfg);
 await add(n,next.filter(l=>!current.includes(l)));await remove(n,current.filter(l=>!next.includes(l)));
 if(cfg.outcomes.includes(label)&&label!=='Duplicate'&&issue.state==='open')await patch(n,{state:'closed',state_reason:label==='Resolved'?'completed':'not_planned'});
 const responses={Fixed:'A fix has been implemented. It may not yet be available in the current test build.',Resolved:'This issue has been resolved. Thank you for your feedback!','Works As Intended':'The reported behavior is consistent with the current intended design.',"Won't Fix":'Following review, this issue will not be addressed at this time.','Cannot Reproduce':'We have been unable to reproduce the issue. Please provide further details if it occurs again.',Duplicate:'This issue duplicates #'+target+'. Please follow the original issue.'};
 if(responses[label]&&stamp)await once(n,'decision-'+stamp,responses[label]+(reason?'\n\nMaintainer note: '+cleanOutput(reason,700):''));
}
async function reopened(n){await remove(n,[...cfg.statuses,...cfg.outcomes,...waiting,'Reopen Requested']);await add(n,['Needs Triage']);}
async function respond(issue){
 const n=issue.number;if(issue.state==='closed'){await add(n,['Reopen Requested']);return;}
 if(names(issue).includes('Waiting for Response')){await remove(n,['Waiting for Response','No Response']);await add(n,['Response Received']);}
}
async function command(issue,c){
 const n=issue.number,line=(c.body||'').trim().split(/\r?\n/)[0],m=/^\/([a-z-]+)(?:\s+(.*))?$/i.exec(line);
 if(!m||!(await authorized(c.user?.login)))return false;
 const action=m[1].toLowerCase(),arg=(m[2]||'').trim(),stamp='c'+c.id;
 if(action==='ai'&&arg==='disable'){await add(n,['AI Disabled']);return true;}
 if(action==='approve'){
  if(issue.state!=='open'||!held(issue))return true;
  await remove(n,['Triage Hold','Rate Limited','Suspected Spam','Spam','Potential Duplicate','Needs Manual Review']);
  await triage(await get(n),true);
  return true;
 }
 if(held(issue))return true;
 const map={confirm:'Confirmed',investigate:'Under Investigation',progress:'In Progress',test:'Needs Testing',fixed:'Fixed',resolve:'Resolved',intended:'Works As Intended',wontfix:"Won't Fix",'cannot-reproduce':'Cannot Reproduce',review:'Under Review',plan:'Planned',discuss:'Needs More Discussion'};
 if(Object.hasOwn(map,action)){if(issue.state==='open'||cfg.outcomes.includes(map[action]))await choose(n,map[action],arg,null,stamp);return true;}
 if(action==='priority'){const p=cfg.priorities.find(x=>x.toLowerCase()===('priority: '+arg).toLowerCase());if(p)await choose(n,p,'',null,stamp);return true;}
 if(action==='duplicate'){const match=/^#?([1-9]\d*)$/.exec(arg);if(match)try{await choose(n,'Duplicate','',Number(match[1]),stamp);}catch(e){if(e.status===404)await once(n,'bad-target-'+stamp,'The requested original issue could not be found.');else throw e;}return true;}
 if(action==='reopen'){if(issue.state==='closed'){await patch(n,{state:'open',state_reason:'reopened'});await reopened(n);}return true;}
 if(action==='needinfo'||action==='wait'){
  if(issue.state!=='open')return true;
  await remove(n,['Response Received','No Response']);await add(n,['Waiting for Response',...(action==='needinfo'?['Missing Information']:[])]);
  await once(n,'wait-'+stamp,'Please provide additional information.'+(arg?'\n\n'+cleanOutput(arg,700):''));return true;
 }
 if(action==='help'){await once(n,'help-'+stamp,'Maintainer commands: /approve, /confirm, /investigate, /progress, /test, /fixed, /resolve, /intended, /wontfix, /duplicate #NUMBER, /cannot-reproduce, /needinfo [details], /wait [details], /review, /plan, /discuss, /priority critical|high|medium|low, /reopen, /ai analyze|summarize|duplicates|diagnose|reply|disable|enable.');return true;}
 if(action==='ai'){
  if(arg==='enable'){await remove(n,['AI Disabled']);return true;}
  if(['analyze','summarize','duplicates','diagnose','reply'].includes(arg)){
   const cs=await comments(n);
   if(cs.some(x=>trustedBot(x)&&x.body.startsWith('<!-- sgs:once ai-command-'+stamp+' -->')))return true;
   await once(n,'ai-command-'+stamp,'Maintainer AI review requested. Results are subject to the issue’s AI consent and usage limits.');
   const fresh=await get(n);await aiTriage(fresh,ruleTriage(fresh,cfg),cs,arg,false);return true;
  }
 }
 return false;
}
async function issueEvent(){
 const n=event.issue?.number;if(!Number.isSafeInteger(n)||event.issue.pull_request)return;
 const issue=await get(n);if(issue.pull_request)return;
 if(kind==='issue_comment'){
  const c=event.comment;if(!c||c.user?.type==='Bot')return;
  if(await command(issue,c))return;
  if(!held(issue)&&c.user?.id===issue.user?.id&&meaningful(c.body))await respond(issue);
  return;
 }
 if(held(issue))return;
 if(event.action==='opened'){await triage(issue);return;}
 if(event.action==='edited'||event.action==='reopened'){
  if(issue.state==='open'&&!decided(issue)){
   const reason=contentRisk(issue);
   if(reason)return hold(issue,reason);
  }
 }
 if(event.action==='edited'){
  if(event.sender?.id===issue.user?.id&&event.changes?.body?.from!==undefined&&event.changes.body.from!==issue.body&&meaningful(issue.body)&&issue.state==='open')await respond(issue);
  return;
 }
 if(event.action==='reopened'&&issue.state==='open'){await reopened(n);return;}
 if(event.action==='closed'&&issue.state==='closed'){await remove(n,[...cfg.statuses,...waiting,'Reopen Requested']);return;}
 if(event.action==='labeled'){
  const label=event.label?.name;
  if(!names(issue).includes(label)||!(await authorized(event.sender?.login)))return;
  if([...cfg.statuses,...cfg.outcomes,...cfg.priorities].includes(label)){if(issue.state==='closed'&&!cfg.outcomes.includes(label)&&!cfg.priorities.includes(label))return;await choose(n,label,'',null,'label-'+String(process.env.GITHUB_RUN_ID||'0'));}
  if(label==='Waiting for Response')await remove(n,['No Response','Response Received']);
 }
}
async function reminders(){
 const open=await all('/issues?state=open&labels='+encodeURIComponent('Waiting for Response'));
 for(const i of open){if(i.pull_request||held(i))continue;
  try{
   const history=await all('/issues/'+i.number+'/events');
   const last=history.filter(x=>x.event==='labeled'&&x.label?.name==='Waiting for Response').sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at))[0];if(!last)continue;
   const cs=await comments(i.number),requests=cs.filter(c=>trustedBot(c)&&c.body.startsWith('<!-- sgs:once wait-')).map(c=>Date.parse(c.created_at));
   const start=Math.max(Date.parse(last.created_at),...requests.filter(Number.isFinite));
   const fresh=await get(i.number);if(held(fresh)||fresh.state!=='open'||!names(fresh).includes('Waiting for Response'))continue;
   if(cs.some(c=>c.user?.id===fresh.user?.id&&Date.parse(c.created_at)>start&&meaningful(c.body))){await respond(fresh);continue;}
   const days=elapsedDays(start);
   if(days>=cfg.reminders.firstDays)await once(i.number,'reminder-'+start,'A friendly reminder: additional information is still needed to investigate this issue. Please respond when you can.');
   if(days>=cfg.reminders.noResponseDays){await add(i.number,['No Response']);
    if(cfg.reminders.autoClose&&names(fresh).includes('Missing Information')&&!names(fresh).some(x=>['Confirmed','In Progress','Needs Testing','Fixed','Planned','Crash','Save Data','Priority: Critical','Priority: High'].includes(x))){
     await once(i.number,'no-response-'+start,'Closing this report because the requested information has not been provided. You may ask a maintainer to reopen it if you have further details.');
     await patch(i.number,{state:'closed',state_reason:'not_planned'});await remove(i.number,[...cfg.statuses,'Waiting for Response']);
    }
   }
  }catch(e){log('Reminder check failed for #'+i.number+': '+(e.status||'error'));}
 }
}
async function statistics(){
 const reports=(await all('/issues?state=all&sort=created&direction=desc')).filter(i=>!i.pull_request);
 const issues=reports.filter(i=>!held(i));
 const spam=reports.filter(i=>names(i).includes('Spam')).length;
 const open=issues.filter(i=>i.state==='open'),closed=issues.filter(i=>i.state==='closed'),week=now()-7*86400000;
 await summary(['# SGS issue summary','','| Metric | Count |','| --- | ---: |','| Confirmed spam (excluded below) | '+spam+' |','| On hold (excluded below) | '+(reports.length-issues.length-spam)+' |','| Open | '+open.length+' |','| Closed | '+closed.length+' |','| Opened in last 7 days | '+issues.filter(x=>Date.parse(x.created_at)>=week).length+' |','| Closed in last 7 days | '+closed.filter(x=>Date.parse(x.closed_at)>=week).length+' |','','## Open issues by label','','| Label | Count |','| --- | ---: |',...[...cfg.categories,...cfg.statuses,...waiting,...cfg.priorities].map(l=>'| '+l+' | '+open.filter(i=>names(i).includes(l)).length+' |')].join('\n'));
}
// A maintainer can opt in to one live, synthetic check on a main-branch push.
// Never send repository data, retry requests, or write to an issue here.
async function checkAI() {
 if(!cfg.ai.enabled||!['hybrid','review'].includes(mode))return reportStatus(null,'disabled');
 const issue={title:'[Bug] Music continues after mute',body:
  'SGS test build RC3 on Windows 11. From a new game, set the music volume to zero in Settings. The music continues at full volume every time. Expected silence. Other sound effects work normally.'};
 const outcome=await requestAI({cfg:{...cfg,ai:{...cfg.ai,maxRetries:0}},model,
  key:process.env.OPENAI_API_KEY,issue,candidates:[]});
 const passed=outcome.result?.categories.includes('Audio');
 const reason=passed?'passed (Audio)':outcome.result?'unexpected-category':outcome.reason;
 await reportStatus(null,reason,outcome.responseModel);
 if(!passed)throw new Error('Synthetic AI check failed: '+reason);
}

if(kind==='push'||kind==='workflow_dispatch'){
 await syncLabels();
 if(kind==='workflow_dispatch'){await reminders();await statistics();}
 else if(event.ref==='refs/heads/main' && process.env.GITHUB_RUN_ATTEMPT==='1' &&
    /^SGS-Check-AI: true$/m.test(event.head_commit?.message??'') && await authorized(event.sender?.login))
  await checkAI();
}
else if(kind==='schedule'){await reminders();await statistics();}
else if(kind==='issues'||kind==='issue_comment'){await syncLabels();await issueEvent();}
