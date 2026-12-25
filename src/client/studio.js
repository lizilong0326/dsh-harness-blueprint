// Fictional inputs shared only by the explicitly labelled interactive example.
export const materials={
  news:[
    {id:'pine',name:'松间 · 团队版降价',from:89,to:69,src:'松间定价页',detail:'团队版每人每月由 89 元下调至 69 元。已有客户从下一个续费周期开始生效。',effect:'每人每月少付 20 元，下次续费生效。'},
    {id:'moss',name:'青藤 · 开放多人批注',src:'青藤更新日志',detail:'文档多人批注本周起向所有用户开放。基础版和团队版均可使用，费用不变。',type:'协作功能'},
    {id:'bay',name:'湾流 · 专业版涨价',from:50,to:55,src:'湾流产品公告',detail:'专业版新用户每人月付从 50 元调整至 55 元。老用户暂时保留原价。',effect:'新用户每人每月多付 5 元，老用户不变。'},
    {id:'aqua',name:'薄荷 · 或将下调年费',src:'行业社区帖',detail:'有用户发帖称薄荷将下调年费。暂未找到官方价格和生效日期，不能当作已确认的变动。',rumor:true,price:true,effect:'尚无公开金额，需核对官方公告。'}
  ],
  quiet:[
    {id:'p2',name:'松间 · 新增访客权限',src:'松间更新日志',detail:'支持按文件夹授予访客只读权限。现有套餐定价不变。',type:'权限管理'},
    {id:'m2',name:'青藤 · 支持离线阅读',src:'青藤产品公告',detail:'移动端可以缓存最近浏览的十份文档，在无网络时阅读。费用不变。',type:'移动端'},
    {id:'b2',name:'湾流 · 优化表格导出',src:'湾流更新日志',detail:'表格导出时可以保留原始筛选条件。套餐定价不变。',type:'数据导出'},
    {id:'a2',name:'薄荷 · 或将上线日历',src:'行业社区帖',detail:'有用户称收到了日历内测邀请，尚无官方公告。',rumor:true}
  ]
}
export const isPrice=x=>!!(x.price||x.from)
export const sampleFields=[
  {key:'scope',title:'关注范围',options:{all:'全部动态',price:'只看价格'}},
  {key:'official',title:'材料来源',options:{true:'仅官方来源',false:'含社区线索'}},
  {key:'mode',title:'没有符合条件的动态时',options:{skip:'跳过本期',notice:'给我提醒'}}
]
export const sampleDefaults={scope:'all',official:true,mode:'skip'}

import { exampleSpecs } from '../host/example-specs.js'
export function acceptedExample(input) {
  const first = (input || '').split(/\n## 用户补充确认（第 \d+ 版）\n/, 1)[0].trim()
  return exampleSpecs.find(item => first === item.input ||
    (item.art === 'weekly' && first.startsWith(item.input + '\n\n') && rulePreset(first.slice(item.input.length + 2))))
}

export function sampled(rules, scene = 'news') {
  return materials[scene].filter(x => (!rules.official || !x.rumor) && (rules.scope === 'all' || isPrice(x)))
}
export const sampleNote = r => [
  '【简报样张规则】',
  r.scope === 'price' ? '只看价格调整，列出调价前后的金额、适用对象和生效时间。' : '汇总功能和价格动态，注明来源。',
  r.official ? '只使用官方来源。' : '允许社区线索，未获证实的内容单独标为待核实。',
  r.mode === 'notice' ? '没有匹配内容时只提醒我，不发送空周报。' : '没有匹配内容时跳过本期。',
  '先生成草稿，发送给团队前由我确认。',
].join('')

// Restore only presets explicitly chosen by the user. A question or an
// arbitrary sentence that happens to mention a rule must not enable it.
const presets = new Map()
for (const mode of ['skip','notice']) for (const official of [true,false]) for (const scope of ['all','price']) {
  const rule = Object.freeze({mode,official,scope})
  presets.set(sampleNote(rule), rule)
}
export const rulePreset = note => presets.get(note)
export function sampleRules(input = '') {
  const [first, ...parts] = input.split(/\n## 用户补充确认（第 \d+ 版）\n/)
  const example = acceptedExample(first)
  if (example?.art !== 'weekly') return sampleDefaults
  for (const part of parts.reverse()) {
    let notes
    try { notes = JSON.parse(part)['用户统一回复与修改要求'] } catch { continue }
    if (typeof notes !== 'string') continue
    const preset = notes.split('\n').reverse().map(rulePreset).find(Boolean)
    if (preset) return preset
  }
  return rulePreset(first.trim().slice(example.input.length + 2)) || sampleDefaults
}

const sampleDraftKey = id => 'dsh.harness-blueprint.weekly.' + id
export function readSampleDraft(id, storage) {
  try {
    const note = (storage || window.localStorage).getItem(sampleDraftKey(id))
    return rulePreset(note) ? note : ''
  } catch { return '' }
}
export function saveSampleDraft(id, note, storage) {
  try {
    const local = storage || window.localStorage
    if (!note) local.removeItem(sampleDraftKey(id))
    else if (rulePreset(note)) local.setItem(sampleDraftKey(id), note)
    else return false
    return true
  } catch { return false }
}

const facts = { goal:'目标', users:'使用者', core_loop:'使用步骤', deliverable:'交付内容', boundaries:'操作边界', constraints:'限制条件' }
const text = v => typeof v === 'string' ? v.trim() : ''
function fieldsFor(task) {
  const result = task.result || {}
  const map = new Map()
  if (result.one_liner) map.set('概要',text(result.one_liner))
  for (const [section, source] of [['',result],['项目推断 · ',result.intent],['需求对照 · ',result.prd_extract]]) {
    for (const [field, label] of Object.entries(facts)) {
      const fact = source?.facts?.[field]
      const value = text(fact?.value || fact)
      if (value) map.set(section + label, value + (fact.status === '待确认' ? '（待确认）' : ''))
    }
  }
  for (const comp of result.components || []) map.set('能力 · ' + comp.id, [comp.name,comp.decision,comp.reason].filter(Boolean).join(' · '))
  for (const gap of result.gaps || []) map.set('检查 · ' + gap.id, [gap.name,gap.priority,gap.verdict||gap.status,gap.reason,...(gap.evidence || [])].filter(Boolean).join(' · '))
  const design=result.design
  if (design?.tool_list?.length) map.set('工具与权限',design.tool_list.map(x=>[x.name,x.permission].filter(Boolean).join(' · ')).sort().join('\n'))
  if (design?.security_and_degradation?.length) map.set('安全与异常处理',design.security_and_degradation.join('\n'))
  if (!task.mock && typeof result.review?.ok === 'boolean') map.set('AI 评审', [result.review.ok?'通过':'未通过',result.review.summary].filter(Boolean).join('\n'))
  return map
}

export function compareTasks(parent, current) {
  const before=fieldsFor(parent), after=fieldsFor(current)
  const rows=[...new Set([...before.keys(),...after.keys()])].map(key=>({key, before:before.get(key)||'', after:after.get(key)||''}))
  const compareQ = (a,b) => {
    const prior = new Set((b.questions || []).map(q=>q.text))
    return (a.questions || []).filter(q=>!prior.has(q.text))
  }
  return { changed:rows.filter(x=>x.before!==x.after), unchanged:rows.filter(x=>x.before===x.after),
    added:compareQ(current,parent), removed:compareQ(parent,current) }
}
