import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const labels = JSON.parse(readFileSync(new URL('../.github/labels.json', import.meta.url)));
const user = {id:42, login:'reporter', type:'User'};
const bot = {login:'github-actions[bot]', type:'Bot'};
const audio = {disposition:'report',confidence:'high',categories:['Audio'],summary:'Music remains audible.',
  questions:[],priority:'medium',duplicates:[],potentialRegression:false};
const body = [
  ['Test Build Version','RC3'], ['Platform','Windows'], ['Issue Category','Audio'],
  ['Device and System Information','Windows 11'], ['Issue Description','Music plays after mute'],
  ['Steps to Reproduce','Set music volume to zero'], ['Expected Behavior','Music stops'],
  ['Reproduction Frequency','Every time'], ['AI Processing','Allow AI-assisted analysis']
].map(pair=>'### '+pair.join('\n\n')).join('\n\n');
const report = {number:12, user, state:'open', created_at:'2026-12-16T11:01:44Z',
  title:'[Bug] Music after mute', body, labels:[{name:'bug'}]};
const filler = body.replace('Music plays after mute','123').replace('Music stops','987').replace('Set music volume to zero','456');
let sequence=0;

// Run the real event handler against an in-memory GitHub/API pair. No network.
async function run({issue=structuredClone(report), action='opened', command, permission='read',
                    history=[], candidates=[], comments=[], result=audio, onAI, push, attempt='1'}={}) {
  const dir=mkdtempSync(join(tmpdir(),'sgs-'));
  const path=join(dir,'event.json'), summary=join(dir,'summary');
  const event=push ? {ref:'refs/heads/main',sender:user,head_commit:{message:push}} :
    {action,issue,sender:user,comment:command && {id:45,user,body:command}};
  writeFileSync(path,JSON.stringify(event));
  writeFileSync(summary,'');
  const previous=process.env, fetcher=globalThis.fetch, print=console.log;
  console.log=()=>{}; // Keep simulated results out of the live workflow log.
  process.env={...previous,GITHUB_REPOSITORY:'test/tracker',GITHUB_TOKEN:'mock',OPENAI_API_KEY:'mock',
    GITHUB_EVENT_NAME:push?'push':command?'issue_comment':'issues', GITHUB_EVENT_PATH:path,
    GITHUB_STEP_SUMMARY:summary,SGS_AI_MODE:'hybrid',OPENAI_MODEL:'gpt-6-luna',GITHUB_RUN_ATTEMPT:attempt};
  const requests=[], unexpected=[];
  const names=()=>issue.labels.map(l=>l.name);
  const json=value=>({ok:true,status:200,json:async()=>structuredClone(value)});
  globalThis.fetch=async (url,options)=>{
    const data=options.body && JSON.parse(options.body);
    if(url==='https://api.openai.com/v1/responses'){
      requests.push(JSON.parse(data.input));
      onAI?.(issue);
      return json({status:'completed',model:'gpt-6-luna',output:[{type:'message',
        content:[{type:'output_text',text:JSON.stringify(result)}]}]});
    }
    const u=new URL(url), p=u.pathname.replace('/repos/test/tracker',''), method=options.method;
    const here='/issues/'+issue.number;
    if(p==='/labels'&&method==='GET')return json(labels);
    if(p==='/collaborators/reporter/permission')return json({permission});
    if(p===here&&method==='GET')return json(issue);
    if(p===here+'/labels'&&method==='POST'){
      for(const name of data.labels)if(!names().includes(name))issue.labels.push({name});
      return json(issue.labels);
    }
    if(p.startsWith(here+'/labels/')&&method==='DELETE'){
      issue.labels=issue.labels.filter(l=>l.name!==decodeURIComponent(p.split('/').at(-1)));
      return json(issue.labels);
    }
    if(p==='/issues/comments'||(p===here+'/comments'&&method==='GET'))return json(comments);
    if(p===here+'/comments'&&method==='POST'){
      const c={id:comments.length+1,user:bot,body:data.body};
      comments.push(c);
      return json(c);
    }
    if(p.startsWith('/issues/comments/')&&method==='PATCH'){
      const c=comments.find(c=>c.id===Number(p.split('/').at(-1)));
      c.body=data.body;
      return json(c);
    }
    if(p==='/issues'&&method==='GET'){
      if(u.searchParams.has('creator'))return json(history);
      return json(candidates);
    }
    unexpected.push([p,method]);
    throw new Error('Unexpected request');
  };
  try {
    await import('../.github/scripts/bot.mjs?test='+ ++sequence);
    assert.deepEqual(unexpected,[]);
    return {issue,labels:names(),requests,comments,summary:readFileSync(summary,'utf8')};
  } finally {
    console.log=print;
    globalThis.fetch=fetcher;
    process.env=previous;
    rmSync(dir,{recursive:true,force:true});
  }
}

test('junk is held before acknowledgment, API, or category assignment, even across events',async()=>{
  const issue={...structuredClone(report),body:filler};
  for(const action of ['opened','opened','edited','reopened']){
    const r=await run({issue,action});
    assert.deepEqual(r.labels,['Triage Hold','Suspected Spam']);
    assert.equal(r.requests.length+r.comments.length,0);
    assert.equal(issue.state,'open');
  }
});

test('bursts, repeated submissions and unavailable history take a non-destructive path',async()=>{
  const history=Array.from({length:3},(_,i)=>({...report,number:i+1,body:body+' '+i,state:'closed'}));
  for(const [items,label] of [[history,'Rate Limited'],[[{...report,number:3}],'Potential Duplicate'],[null,'Needs Manual Review']]){
    const r=await run({history:items});
    assert.deepEqual(r.labels,['Triage Hold',label]);
    assert.equal(r.comments.length+r.requests.length,0);
  }
});

test('maintainer-only release resumes triage without overriding consent or AI Disabled',async()=>{
  const issue={...report,labels:[{name:'Triage Hold'},{name:'Rate Limited'},{name:'AI Disabled'}]};
  const denied=await run({issue,command:'/approve'});
  assert.ok(denied.labels.includes('Triage Hold'));
  const allowed=await run({issue,command:'/approve',permission:'write'});
  assert.deepEqual(allowed.labels,['AI Disabled','bug','Audio','Windows','Needs Triage']);
  assert.equal(allowed.requests.length,0);
  assert.equal(allowed.comments.length,1);
  const optOut=await run({issue:{...structuredClone(report),body:body.replace('Allow AI-assisted analysis','Do not use AI')}});
  assert.equal(optOut.requests.length,0);
  assert.ok(optOut.labels.includes('Audio'));
});

test('one eligible AI result is published, unrelated spam never becomes a candidate',async()=>{
  const candidates=[{...report,number:3,labels:[{name:'Spam'}]}, {...report,number:4,body:filler},{...report,number:5}];
  const first=await run({candidates});
  assert.ok(first.labels.includes('AI Reviewed'));
  assert.match(first.summary,/ai-reviewed.*gpt-6-luna/);
  assert.match(first.comments[0].body,/Music remains audible/);
  assert.deepEqual(first.requests[0].candidates.map(c=>c.number),[5]);
  const retry=await run({issue:first.issue,comments:first.comments});
  assert.equal(retry.requests.length,0);
  assert.equal(retry.comments.length,1);
});

test('validated AI spam, abstention and stale results never publish generated text',async()=>{
  for(const [changes,label] of [[{disposition:'spam'},'Suspected Spam'],[{confidence:'low'},'Needs Manual Review']]){
    const r=await run({result:{...audio,...changes}});
    assert.ok(r.labels.includes(label));
    assert.ok(!r.labels.includes('AI Reviewed'));
    assert.doesNotMatch(r.comments[0].body,/Music remains audible/);
    assert.equal(r.issue.state,'open');
  }
  const stale=await run({onAI:i=>i.body=i.body.replace('Allow AI-assisted analysis','Do not use AI')});
  assert.match(stale.summary,/issue-changed/);
  assert.doesNotMatch(stale.comments[0].body,/Music remains audible/);
  assert.ok(!stale.labels.includes('AI Reviewed'));
});

test('live diagnostic needs an explicit trusted push and only uses synthetic text',async()=>{
  const push='Deploy\n\nSGS-Check-AI: true';
  assert.equal((await run({push})).requests.length,0);
  assert.equal((await run({push:'Deploy',permission:'admin'})).requests.length,0);
  assert.equal((await run({push,permission:'admin',attempt:'2'})).requests.length,0);
  const check=await run({push,permission:'admin'});
  assert.equal(check.requests.length,1);
  assert.deepEqual(check.requests[0].candidates,[]);
  assert.match(check.summary,/passed \(Audio\)/);
  assert.equal(check.comments.length,0);
});
