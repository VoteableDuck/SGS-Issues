import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {inspectResponse, ruleTriage} from '../.github/scripts/core.mjs';
import {contentRisk, historyRisk, holdLabels, eligibleCandidate} from '../.github/scripts/screen.mjs';

const cfg = JSON.parse(readFileSync(new URL('../.github/bot-config.json',import.meta.url)));
const now = Date.UTC(2026, 11, 16);
const form = entries => Object.entries(entries).map(([k,v])=>'### '+k+'\n\n'+v).join('\n\n');
function report(description='Music plays when muted', steps='Set music to zero', expected='Silence') {
  return {number:12, user:{id:10}, created_at:new Date(now).toISOString(), title:'[Bug] Audio', labels:['bug'],
    body:form({'Test Build Version':'20261216', Platform:'Windows','Device and System Information':'Windows 11',
      'Issue Description':description,'Steps to Reproduce':steps,'Expected Behavior':expected,
      'Reproduction Frequency':'Every time','AI Processing':'Allow AI-assisted analysis'})};
}
const before = (number, minutes, overrides={}) => ({...report('Problem '+number), number,
  created_at:new Date(now - minutes*60000).toISOString(), ...overrides});

test('reject multiple junk fields even with real dropdowns and checklists',()=>{
  for(const args of [['345','345','345'], ['1y23','４５６','7\u200b89'],
    ['x','???111', '222'],['test','asdf','foo'],['aaaaaaa','bbbbbb','x']])
    assert.equal(contentRisk(report(...args)),'filler');
  assert.equal(contentRisk(report('same','same','same')),'repeated-text');
  assert.equal(contentRisk({body:form({'Feature Description':'1','Motivation and Benefits':'22'})}),'filler');
  assert.equal(contentRisk({body:form({'Issue Description':'https://example.com'})}),'no-prose');
});

test('uncertain short text and numeric comparisons only require review',()=>{
  const reason=contentRisk({...report('An unrelated sentence','Abc','b2314'), title:'[Bug] xy'});
  assert.equal(reason,'short-placeholders');
  assert.deepEqual(holdLabels(reason),['Triage Hold','Needs Manual Review']);
  assert.deepEqual(holdLabels(contentRisk(report('30','Start a new game outside','60'))),['Triage Hold','Needs Manual Review']);
});

test('keep short Unicode reports, versions, error codes, logs and feature requests',()=>{
  for(const issue of [report('閃退','開門','進屋'),report('E1024','Start','Open'),
    report('30','Walk downtown','60 FPS'),report('黒い画面','起動','メニュー'),
    {body:form({'Feature Description':'放大介面','Motivation and Benefits':'字太小'})}])
    assert.equal(contentRisk({...issue,title:'[Bug] UI'}),null);
});

test('only previous issues by the same user count, including closed issues',()=>{
  const check = history => historyRisk(report(),history,cfg.moderation);
  const ignored = [report(),before(13,0),before(3,2,{user:{id:11}}),before(4,1,{pull_request:{}}),before(5,1440)];
  const previous = [...ignored,before(1,1),before(2,0)];
  assert.equal(check(previous),null);
  assert.equal(check([...previous,before(6,10)]),null);
  assert.equal(check([...previous,before(6,9,{state:'closed'})]),'burst');
  const spread=Array.from({length:8},(_,i)=>before(i+1,20*i));
  assert.equal(check(spread.slice(1)),null);
  assert.equal(check(spread),'daily-limit');
  assert.equal(check(null),'history-unavailable');
});

test('ignore template boilerplate when checking for repeated submissions',()=>{
  const copy={...before(1,30),body:report('MUSIC plays when muted!!').body.replace('Windows','Android')};
  assert.equal(historyRisk(report(),[copy],cfg.moderation),'same-report');
  assert.equal(historyRisk(report(),[before(1,30)],cfg.moderation),null);
});

test('never send suspicious, incomplete, ambiguous or non-consenting candidates',()=>{
  const i=report(), allowed=c=>eligibleCandidate(c,{number:99},cfg);
  assert.ok(allowed(i));
  for(const l of ['Triage Hold','Spam','Rate Limited','Suspected Spam','AI Disabled','Needs Manual Review'])
    assert.equal(allowed({...i,labels:[{name:l}]}),false);
  assert.equal(allowed(report('34','5','6')),false);
  assert.equal(allowed(report('','Step','OK')),false);
  assert.equal(allowed({...i,pull_request:{}}),false);
  const ambiguous={...i,body:i.body+'\n\n### AI Processing\n\nDo not use AI'};
  assert.equal(ruleTriage(ambiguous,cfg).consent,false);
  assert.equal(allowed(ambiguous),false);
});

test('distinguish valid abstentions, refusals, API limits and malformed output',()=>{
  const result={disposition:'report',categories:['Audio'],confidence:'high',summary:'Audio skips',
    questions:[],duplicates:[],priority:'low',potentialRegression:false};
  const inspect=data=>inspectResponse(data,cfg,[]).reason;
  const message=part=>inspect({status:'completed',output:[{type:'message',content:[part]}]});
  const assess=changes=>message({type:'output_text',text:JSON.stringify({...result,...changes})});
  assert.equal(assess({}),'ok');
  assert.equal(assess({confidence:'low'}),'low-confidence');
  assert.equal(assess({disposition:'spam'}),'ai-spam');
  assert.equal(assess({disposition:'spam',confidence:'medium'}),'unclear');
  assert.equal(assess({disposition:'unclear'}),'unclear');
  assert.equal(assess({categories:['Spam']}),'invalid-categories');
  assert.equal(assess({duplicates:[99]}),'invalid-duplicates');
  assert.equal(assess({summary:''}),'empty-summary');
  assert.equal(message({type:'refusal'}),'refusal');
  assert.equal(message({type:'output_text',text:'bad'}),'invalid-json');
  assert.equal(inspect({status:'incomplete',incomplete_details:{reason:'max_output_tokens'}}),'incomplete-max_output_tokens');
  assert.equal(inspect({status:'completed',output:[null]}),'missing-output');
});
