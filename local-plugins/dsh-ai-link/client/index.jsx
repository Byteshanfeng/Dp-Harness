import React, {useEffect, useRef, useState} from 'react'
import {Button, IconLinkOutlineRegular} from '@deepseek-ai/dsh-client-ui-primitives'
import {zh,en} from './locales.js'
import css from './styles.css'

const receiptKey = 'dsh.ai-link.pending.v1'
const active = new Set(['queued','claimed'])
async function call(method,args,signal) {
  const fetcher = globalThis.__DSH_TRANSPORT__?.fetch ?? globalThis.fetch.bind(globalThis)
  const response = await fetcher('/api/ai-link',{method:'POST',headers:{'content-type':'application/json'},signal,body:JSON.stringify({method,args})})
  const data = await response.json()
  if (!response.ok) throw new Error(data.error)
  return data
}

function Page({t}) {
  const [peers,setPeers]=useState([]), [peer,setPeer]=useState(''), [listing,setListing]=useState(null)
  const [workspace,setWorkspace]=useState(''), [detail,setDetail]=useState(null), [draft,setDraft]=useState('')
  const [busy,setBusy]=useState(false), [error,setError]=useState(''), [receipt,setReceipt]=useState(()=>{
    try { return JSON.parse(sessionStorage.getItem(receiptKey)) } catch (error) { return null }
  })
  const controller=useRef(null), lock=useRef(false)
  function remember(value) {
    if (value) sessionStorage.setItem(receiptKey,JSON.stringify(value))
    else sessionStorage.removeItem(receiptKey)
    setReceipt(value)
  }
  async function run(action) {
    if(lock.current) return
    lock.current=true
    const operation=new AbortController()
    controller.current=operation
    setBusy(true); setError('')
    try { await action(operation.signal) }
    catch (cause) { if (!operation.signal.aborted) setError(cause.message || 'BRIDGE_FAILED') }
    finally { if (controller.current===operation) {lock.current=false; setBusy(false)} }
  }
  async function read(method,args,signal) {
    let response=await call(method,args,signal)
    while(active.has(response.status)) response=await call('request_status',{request_id:response.id},signal)
    if(response.status!=='completed'||response.is_error) throw new Error(response.status==='uncertain'?'uncertain':'failed')
    return response.result
  }
  async function selectPeer(value,signal) {
    setPeer(value); setDetail(null); setListing(null); setWorkspace(''); setDraft('')
    if (!value) return
    const data=await read('list_sessions',{peer:value},signal)
    setListing(data); setWorkspace(data.workspaces[0]??'')
  }
  async function discover(signal) {
    const data=await call('list_peers',{},signal)
    setPeers(data.peers)
    const next=data.peers.find(p=>p.peer===peer&&p.online&&!p.revoked)??data.peers.find(p=>p.online&&!p.revoked)
    await selectPeer(next?.peer??'',signal)
  }
  useEffect(()=>{void run(discover);return ()=>{controller.current?.abort();controller.current=null;lock.current=false}},[])
  async function open(id,signal,device=peer) {
    setDetail(await read('read_session',{peer:device,session_id:id},signal))
  }
  async function submit(ticket,signal) {
    remember(ticket)
    const data=ticket.id ? await call('request_status',{request_id:ticket.id},signal) : await call(ticket.method,ticket.args,signal)
    remember({...ticket,id:data.id,status:data.is_error&&data.status==='completed'?'failed':data.status})
    if(data.status==='completed'&&!data.is_error) {
      await selectPeer(ticket.args.peer,signal)
      await open(data.result?.session_id??ticket.args.session_id,signal,ticket.args.peer)
    }
  }
  function write(method,fields) {
    const ticket={method,args:{peer,...fields,client_id:crypto.randomUUID()}}
    void run(signal=>submit(ticket,signal))
  }
  const waiting=receipt&&(!receipt.status||active.has(receipt.status))
  const label=value=>Object.hasOwn(en,value)?t(value):value
  const writable=detail?.kind==='bridge'
  return <section className="al-page"><div className="al-content"><header><h1>{t('title')}</h1>
    <Button disabled={busy} onClick={()=>run(discover)}>{t('refresh')}</Button></header>
    {error&&<p role="alert">{label(Object.hasOwn(en,error)?error:'BRIDGE_FAILED')}</p>}
    {busy&&<p role="status">{t('loading')}</p>}
    <label>{t('device')}<select value={peer} disabled={busy} onChange={e=>run(signal=>selectPeer(e.target.value,signal))}>
      <option value="">{t('select')}</option>{peers.map(p=><option key={p.peer} value={p.peer} disabled={p.revoked||!p.online}>{p.peer} · {t(p.revoked?'revoked':p.online?'online':'offline')}</option>)}</select></label>
    {!busy&&!error&&!peers.length&&<p>{t('empty')}</p>}
    {receipt&&<aside aria-live="polite"><strong>{t('notice')}</strong><p>{t(!receipt.status?'unknown':active.has(receipt.status)?'pending':receipt.status==='completed'?'accepted':Object.hasOwn(en,receipt.status)?receipt.status:'unknown')}</p>
      {waiting&&<Button disabled={busy} onClick={()=>run(signal=>submit(receipt,signal))}>{t(receipt.id?'check':'retry')}</Button>}
      {!waiting&&<Button disabled={busy} onClick={()=>remember(null)}>{t('dismiss')}</Button>}</aside>}
    {listing&&<><div className="al-box"><header><h2>{detail?detail.title||t('detail'):t('new')}</h2>
      {detail&&<Button disabled={busy} onClick={()=>{setDetail(null);setDraft('')}}>{t('back')}</Button>}</header>
      {detail?<><p>{detail.workspace} · {label(detail.status??'readonly')}</p>
        <div className="al-events">{detail.events.map((e,i)=><p key={i}>{e.text||e.hint||e.tool||label(e.is_error?'failed':'done')}</p>)}
        {!detail.events.length&&<p>{t('noEvents')}</p>}</div>
        <Button disabled={busy} onClick={()=>run(signal=>open(detail.session_id,signal))}>{t('refresh')}</Button></>:
        <label>{t('workspace')}<select value={workspace} disabled={busy} onChange={e=>setWorkspace(e.target.value)}>{listing.workspaces.map(w=><option key={w}>{w}</option>)}</select></label>}
      {(!detail||writable)&&<><label>{t('task')}<textarea rows={3} maxLength={16000} value={draft} onChange={e=>setDraft(e.target.value)} disabled={busy}/></label>
        <div className="al-actions"><Button variant="primary" disabled={busy||waiting||!draft.trim()||(!detail&&!workspace)}
          onClick={()=>detail?write('send_message',{session_id:detail.session_id,text:draft}):write('start_session',{workspace,text:draft})}>{t(detail?'send':'start')}</Button>
        {writable&&['running','queued'].includes(detail.status)&&<Button disabled={busy||waiting} onClick={()=>write('stop_session',{session_id:detail.session_id})}>{t('stop')}</Button>}</div></>}</div>
      <div className="al-box"><h2>{t('sessions')}</h2>{listing.sessions.map(s=><button key={s.session_id} disabled={busy} className="al-session" onClick={()=>run(signal=>open(s.session_id,signal))}>
        <strong>{s.title||s.session_id}</strong><span>{s.workspace} · {label(s.status??'readonly')}</span></button>)}
        {!listing.sessions.length&&<p>{t('noSessions')}</p>}{listing.next_cursor&&<small>{t('more')}</small>}</div></>}
  </div></section>
}

export const inject=['slots','locale']
export function apply(ctx) {
  const ns='aiLink', id='dsh-ai-link'
  ctx.effect(()=>ctx.locale.register(ns,{zh,en}))
  ctx.effect(()=>{const style=document.createElement('style');style.textContent=css;document.head.appendChild(style);return ()=>style.remove()})
  ctx.effect(()=>ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:id,locale:ns},Page)))
  ctx.effect(()=>ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({name:'sidebar.panellist',id,order:8,locale:ns,label:()=>ctx.locale.bind(ns)('title')},IconLinkOutlineRegular)))
}
