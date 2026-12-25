import React, {useLayoutEffect, useRef, useState} from 'react'
import {area,curveBasis} from 'd3-shape'
import {IconArrowRight, IconArrowUpRight, IconFiles, IconX, IconArrowBackUp, IconInboxOff} from '@tabler/icons-react'
import {useReducedMotion} from '../motion.js'
import {sampleFields, sampleNote, rulePreset, materials, sampled, isPrice} from '../studio.js'

import { PanelDialog } from './PanelOverlay.jsx'

export function SheetDialog({ title, children, onClose, wide = false }) {
  return <PanelDialog title={title} onClose={onClose} wide={wide}>{children}</PanelDialog>
}

// A local visualisation of the same twelve fictional weeks as the proposal.
function ActivityPlot({scope,official,count}) {
  const ref=useRef(null), values=useRef(Array(12).fill(0))
  const reduce=useReducedMotion()
  const weeks=scope==='price'?[0,1,1,2,3,0,2,1,6,2,0]:[1,3,2,5,13,1,4,2,15,7,1]
  const next=[...weeks.map((n,i)=>n+(official?0:[0,0,1,2,0,0,4,0,1,1,2][i])),count]
  useLayoutEffect(()=>{
    const el=ref.current
    if(!window.CanvasRenderingContext2D)return
    const ctx=el.getContext('2d')
    if(!ctx)return
    const initial=values.current
    const start=performance.now()
    let id
    const draw=()=>{
      const w=el.clientWidth,h=el.clientHeight
      if(!w||!h)return
      const ratio=Math.min(window.devicePixelRatio||1,3)
      if(el.width!==Math.round(w*ratio)||el.height!==Math.round(h*ratio)){el.width=Math.round(w*ratio); el.height=Math.round(h*ratio)}
      ctx.setTransform(ratio,0,0,ratio,0,0)
      ctx.clearRect(0,0,w,h)
      const points=[0,...values.current,0]
      for(let i=0;i<=24;i++){
        const k=i/24
        const band=area().curve(curveBasis).context(ctx)
          .x((v,j)=>w*(.94*j/(points.length-1)+.055*k)).y0(h+1).y1(v=>h+1-v*h*.83/11*(1-.78*k))
        ctx.beginPath(); band(points)
        ctx.fillStyle=`hsl(${231+11*k},${96-10*k}%,${97-40*k}%)`
        ctx.fill();ctx.strokeStyle=`rgba(50,76,225,${.30+.66*k})`;ctx.lineWidth=.8;ctx.stroke()
      }
    }
    const run=time=>{
      const u=reduce?1:Math.min(1,Math.max(0,(time-start)/580))
      values.current=next.map((n,i)=>n+(initial[i]-n)*(1-u)**4)
      draw()
      if(u<1)id=requestAnimationFrame(run)
    }
    run(start)
    const observer=new ResizeObserver(draw)
    observer.observe(el)
    return ()=>{observer.disconnect();cancelAnimationFrame(id)}
  },[scope,official,count,reduce])
  return <figure><canvas ref={ref} role="img" aria-label={'近十二周模拟动态数量，依次为 '+next.join('、')}/><figcaption>近 12 周 · {scope==='price'?'价格':'竞品'}动态</figcaption></figure>
}

function TogglePair({label,value,items,onChange}) {
  return <div role="group" aria-label={label} className={'hb-sheet-pair'+(value===items[1][0]?' hb-sheet-second':'')}>
    {items.map(([code,name])=><button type="button" key={code} aria-pressed={value===code} onClick={()=>onChange(code)}>{name}</button>)}
  </div>
}

export function LiveSample({initialRules, onAttach, attached, canEdit=true, onUse, onDismiss}) {
  const [scene,setScene]=useState('news')
  const [rules,setRules]=useState(()=>rulePreset(attached)||initialRules)
  const [source,setSource]=useState(null)
  const list=useRef(null),old=useRef(new Map())
  const reduced=useReducedMotion()
  const rows=sampled(rules,scene)
  const prices=rows.filter(x=>x.from).length,extra=rows.filter(x=>!isPrice(x)&&!x.rumor).length
  const priceOnly=rules.scope==='price',empty=rows.length===0
  const change=patch=>{
    const next={...rules,...patch}
    setRules(next)
    if(attached)onAttach(sampleNote(next))
  }
  useLayoutEffect(()=>{
    const positions=new Map()
    for(const node of list.current.children){
      const key=node.dataset.row,prev=old.current.get(key),y=node.offsetTop
      positions.set(key,y)
      if(!reduced && node.animate && prev!==y)node.animate([{opacity:prev==null?0:1,transform:'translateY('+((prev??y+7)-y)+'px)'},{opacity:1,transform:'none'}],{duration:370,easing:'cubic-bezier(.2,.74,.2,1)'})
    }
    old.current=positions
  },[rules,scene,reduced])
  const sourceRow=materials[scene].find(x=>x.id===source)
  return <div className="hb-sample-live">
    <div className="hb-sheet-head">
      <TogglePair label="模拟场景" value={scene} items={[['news','本周动态'],['quiet','无调价的一周']]} onChange={setScene}/>
      <TogglePair label="关注范围" value={rules.scope} items={Object.entries(sampleFields[0].options)} onChange={scope=>change({scope})}/>
      <button type="button" className="hb-task-link" onClick={()=>setSource('all')}><IconFiles size={16}/>4 条模拟材料</button>
    </div>
    <section className="hb-edition">
      <div className="hb-sheet-cover">
        <div>
          <span>MARKET INTELLIGENCE　/　VOL. 24</span>
          <h2>{empty?'本周无调价':priceOnly?'价格周报':'竞品周报'}</h2>
          <p>{empty?'预演结果 · 不生成简报':[prices?prices+' 次调价':'',extra?extra+' 项功能更新':'',rows.some(x=>x.rumor)?'1 条待核实':''].filter(Boolean).join(' · ')}</p>
        </div>
        <ActivityPlot {...rules} count={rows.length}/>
      </div>
      <div className="hb-sheet-events" ref={list}>
        {empty?<div className="hb-sheet-skipped" data-row={rules.mode}>
          <IconInboxOff size={26}/><h3>{rules.mode==='skip'?'跳过本期，不发送':'只给你一条提醒'}</h3>
          <p>{rules.mode==='skip'?'本周没有匹配的价格变动，团队不会收到空周报。':'“本周检查了 4 条动态，没有发现调价。” 仅自己可见。'}</p>
          <button type="button" className="hb-task-link" onClick={()=>setSource('all')}>查看排除原因 <IconArrowRight size={16}/></button>
        </div>:rows.map((x,i)=><button type="button" key={x.id} data-row={x.id} className="hb-sheet-row" onClick={()=>setSource(x.id)}>
          <i>0{i+1}</i>
          <span><b>{x.name}</b>{priceOnly&&<span>{x.effect}</span>}<small>{x.src} <IconArrowUpRight size={13}/></small></span>
          <span>{x.from?<><strong><small>¥{x.from}</small><IconArrowRight size={15}/>¥{x.to}</strong><em>{x.to>x.from?'+':''}{Math.round(100*(x.to/x.from-1))}%</em></>:x.rumor?'待核实':x.type}</span>
        </button>)}
      </div>
      <footer><span>{empty?'仅预演本期处理方式':'产品组  /  周一早间版'}</span>示例样张 · 数据虚构</footer>
    </section>
    <div className="hb-rulebar">
      <header><b>试一试规则</b><span role="status">收录 {rows.length} 条，排除 {4-rows.length} 条</span>
        <button type="button" className="hb-task-link" onClick={()=>{setRules(initialRules);if(attached)onAttach('')}}><IconArrowBackUp size={15}/>重置</button></header>
      <div>
        {sampleFields.slice(1).map(({key,title,options})=><section key={key}><span>{key==='mode'?'没有匹配内容时':title}</span>
          <TogglePair label={title} value={rules[key]} items={Object.entries(options).map(([k,v])=>[key==='official'?k==='true':k,v])} onChange={value=>change({[key]:value})}/>
        </section>)}
      </div>
      {onUse?<footer><span>只填入需求，不调用模型。</span><button className="hb-btn hb-btn-primary" type="button" onClick={()=>onUse(sampleNote(rules))}>用这套规则写需求</button></footer>
        :canEdit&&<footer><span>{attached?'已加入修改草稿，生成新版才会提交。':'试验只影响样张。可将选中的规则加入修改草稿。'}</span>
          <button type="button" className="hb-task-link" onClick={()=>onAttach(attached?'':sampleNote(rules))}>{attached?'撤回规则':'加入修改草稿'}<IconArrowRight size={15}/></button></footer>}
      {onDismiss&&<button type="button" className="hb-task-link" onClick={onDismiss}>返回蓝图</button>}
    </div>
    {source&&<SheetDialog title={sourceRow?'核对来源':'模拟材料与取舍'} onClose={()=>setSource(null)}>
      <p>以下均为演示材料，未访问真实网站。</p>
      {(sourceRow?[sourceRow]:materials[scene]).map(x=><div className="hb-source-item" key={x.id}>
        <span>{x.src} · {rows.includes(x)?x.rumor?'待核实':'已收录':x.rumor&&rules.official?'非官方来源，已排除':'不涉及价格，已排除'}</span>
        <h3>{x.name}</h3><p>{x.detail}</p>
      </div>)}
      {sourceRow&&<button type="button" className="hb-task-link" onClick={()=>setSource('all')}>查看全部材料 <IconArrowRight size={15}/></button>}
    </SheetDialog>}
  </div>
}
