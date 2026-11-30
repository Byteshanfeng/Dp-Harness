/** Searchable item switching uses a native top-layer popover with light dismissal. */
import React from 'react'

/** @param {object} props - Available choices, selected id and localized controls. @returns {React.ReactNode} Searchable picker. */
export function SearchPicker({ items, value, onChange, disabled, label, placeholder, searchLabel, emptyLabel, compact=false }) {
  const id=React.useId(),button=React.useRef(null),menu=React.useRef(null),search=React.useRef(null)
  const [opened,setOpened]=React.useState(false),[query,setQuery]=React.useState(''),[active,setActive]=React.useState(0),[position,setPosition]=React.useState({})
  const selected=items.find(project=>project.id===value)
  const filtered=items.filter(project=>project.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const close=focus=>{menu.current.hidePopover();if(focus)button.current.focus()}
  const place=()=>{
    const rect=button.current.getBoundingClientRect(),width=Math.min(compact?Math.max(220,rect.width):320,window.innerWidth-16)
    const below=window.innerHeight-rect.bottom-16,above=rect.top-16,useAbove=below<200&&above>below
    const height=Math.max(0,Math.min(320,useAbove?above:below))
    setPosition({left:Math.max(8,Math.min(rect.left,window.innerWidth-width-8)),top:useAbove?rect.top-8:rect.bottom+8,transform:useAbove?'translateY(-100%)':undefined,width,maxHeight:height})
  }
  React.useEffect(()=>{
    const target=menu.current
    const toggle=event=>{
      const open=event.newState==='open';setOpened(open)
      if(open){setQuery('');setActive(0);if(window.matchMedia('(hover: hover)').matches)search.current.focus()}
    }
    target.addEventListener('toggle',toggle)
    return()=>target.removeEventListener('toggle',toggle)
  },[])
  React.useEffect(()=>{
    if(!opened)return
    const dismiss=event=>{if(event.type==='resize'||!menu.current.contains(event.target))close(false)}
    window.addEventListener('resize',dismiss);document.addEventListener('scroll',dismiss,true)
    return()=>{window.removeEventListener('resize',dismiss);document.removeEventListener('scroll',dismiss,true)}
  },[opened])
  const choose=project=>{onChange(project.id);close(true)}
  const keyDown=event=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close(true)}
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      event.preventDefault();setActive(index=>Math.max(0,Math.min(filtered.length-1,index+(event.key==='ArrowDown'?1:-1))))
    }
    if(event.key==='Enter'&&filtered[active]){event.preventDefault();choose(filtered[active])}
  }
  return <div className={compact?"ai-project-picker ai-model-picker":"ai-project-picker"}>
    <button ref={button} type="button" className="ai-project-trigger" disabled={disabled} aria-haspopup="listbox" aria-expanded={opened} popoverTarget={id} onClick={place} onKeyDown={event=>{if(event.key==='ArrowDown'){event.preventDefault();place();menu.current.showPopover()}}}>
      <span className="ai-project-label">{label}</span><span className="ai-project-name">{selected?.name??placeholder}</span>{compact?<span aria-hidden="true" className="ai-picker-chevron"/>:<span aria-hidden="true">▾</span>}
    </button>
    <div ref={menu} id={id} popover="auto" className="ai-project-menu" style={position} onKeyDown={keyDown}>
      <input ref={search} type="search" role="combobox" aria-label={searchLabel} aria-expanded="true" aria-controls={`${id}-list`} aria-activedescendant={filtered[active]?`${id}-${filtered[active].id}`:undefined} value={query} placeholder={searchLabel} onChange={event=>{setQuery(event.target.value);setActive(0)}}/>
      <div id={`${id}-list`} role="listbox" aria-label={placeholder} className="ai-project-options">
        {filtered.map((project,index)=><button key={project.id} id={`${id}-${project.id}`} type="button" role="option" aria-selected={project.id===value} data-active={index===active} onFocus={()=>setActive(index)} onMouseMove={()=>setActive(index)} onClick={()=>choose(project)}><span className="ai-project-option-name">{project.name}</span><span aria-hidden="true">{project.id===value?'✓':''}</span></button>)}
        {!filtered.length&&<p className="ai-muted">{emptyLabel}</p>}
      </div>
    </div>
  </div>
}
