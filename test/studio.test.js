import {test} from 'node:test'
import assert from 'node:assert/strict'
import {exampleSpecs} from '../src/host/example-specs.js'
import {acceptedExample, sampled, sampleRules, sampleDefaults, sampleNote, readSampleDraft, saveSampleDraft, compareTasks} from '../src/client/studio.js'
import {questionsForStage} from '../src/client/decisions.js'

const example = exampleSpecs.find(s=>s.art==='weekly')
const price = {scope:'price',official:true,mode:'notice'}
const revised = (input,notes,n=2,other={}) => input+'\n\n## 用户补充确认（第 '+n+' 版）\n'+JSON.stringify({'用户统一回复与修改要求':notes,...other})

test('只有原样采用的样张能启用虚构数据，标题和自写内容不能误命中',()=>{
  assert.equal(acceptedExample(example.title),undefined)
  assert.equal(acceptedExample(example.input+'\n\n我的补充'),undefined)
  assert.equal(acceptedExample(example.input+'\n\n'+sampleNote(price)+'我的补充'),undefined)
  assert.equal(acceptedExample(example.input),example)
  assert.equal(acceptedExample(example.input+'\n\n'+sampleNote(price)),example)
})
test('八种样张规则可从原始输入和后续版本还原，问题与普通回复不会启用规则',()=>{
  for(const scope of ['all','price']) for(const mode of ['skip','notice']) for(const official of [true,false]){
    const r={scope,mode,official}, note=sampleNote(r)
    const original=example.input+'\n\n'+note
    assert.deepEqual(sampleRules(original),r)
    const followup=revised(revised(example.input,'其他补充\n\n'+note),'试用',3,{问题:sampleNote(price)})
    assert.deepEqual(sampleRules(followup),r)
    assert.deepEqual(sampleRules(revised(original,sampleNote(price))),price)
  }
  assert.deepEqual(sampleRules(revised(example.input,'',2,{问题:sampleNote(price)})),sampleDefaults)
  assert.deepEqual(sampleRules(revised('任意内容',sampleNote(price))),sampleDefaults)
})
test('只看价格过滤和无调价场景，未证实线索必须显式开启',()=>{
  assert.equal(sampled(sampleDefaults).length,3)
  assert.deepEqual(sampled(price).map(x=>x.id),['pine','bay'])
  assert.equal(sampled(price,'quiet').length,0)
  assert.equal(sampled({...price,official:false}).filter(x=>x.rumor).length,1)
})
test('样张规则按任务暂存，撤回后清空，存储受限时降级',()=>{
  const store = new Map()
  const local={getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)}
  const note=sampleNote(price)
  assert.equal(saveSampleDraft('a',note,local),true)
  assert.equal(readSampleDraft('a',local),note)
  assert.equal(readSampleDraft('b',local),'')
  assert.equal(saveSampleDraft('a','不属于样张的用户输入',local),false)
  assert.equal(readSampleDraft('a',local),note)
  assert.equal(saveSampleDraft('a','',local),true)
  assert.equal(store.size,0)
  assert.equal(saveSampleDraft('a',note,{}),false)
  assert.equal(readSampleDraft('a',{}),'')
})
test('提交要求不算成方案变化，真实权限变化和问题增减可查',()=>{
  const v1={result:{facts:{goal:{value:'做周报'}},design:{tool_list:[{name:'资料',permission:'读取'}]}},questions:[{text:'来源？'}]}
  const v2={...structuredClone(v1),clarification:{notes:'开放写入'},questions:[{text:'谁确认？'}]}
  assert.equal(compareTasks(v1,v2).changed.length,0)
  v2.result.design.tool_list[0].permission='写入'
  const diff=compareTasks(v1,v2)
  assert.deepEqual(diff.changed,[{key:'工具与权限',before:'资料 · 读取',after:'资料 · 写入'}])
  assert.deepEqual(diff.added,v2.questions)
  assert.deepEqual(diff.removed,v1.questions)
})
test('项目检查对照保留结论和理由的变化',()=>{
  const withGap=(verdict,reason)=>({result:{gaps:[{id:'s03',verdict,reason,priority:'P0',evidence:['a']}]}})
  const v1=withGap('缺失','没有证据')
  const diff=compareTasks(v1,withGap('部分','有确认框'))
  assert.match(diff.changed[0].before,/缺失 · 没有证据/)
  assert.match(diff.changed[0].after,/部分 · 有确认框/)
})
test('阶段入口定位最终版关联问题，不混入未完成的步骤和其他材料',()=>{
  const plan={kind:'plan',status:'completed',questions:['需求','设计','组件'].map((category,id)=>({id:String(id),text:category+'问题',category})),trace:[{id:'design_retry',status:'done'}]}
  assert.equal(questionsForStage(plan,'rules')[0].category,'组件')
  assert.equal(questionsForStage(plan,'design').length,0)
  assert.equal(questionsForStage(plan,'design_retry')[0].category,'设计')
  assert.equal(questionsForStage({...plan,status:'running'},'extract').length,0)
  const audit={...plan,kind:'audit',result:{intent:{unknowns:['需求问题']},prd_extract:{unknowns:['其他问题']}}}
  assert.equal(questionsForStage(audit,'extract').length,0)
  assert.equal(questionsForStage(audit,'infer')[0].category,'需求')
})
