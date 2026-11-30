/** Photo modeling stays on the main page; exports are available from the preview. */
import React from 'react'
import { modelingChoices as uniqueModelChoices } from './model-choices.js'
import { completedMeshJobs } from './model-jobs.js'
import { resolveDesign } from '../design.mjs'
import { SearchPicker } from './search-picker.jsx'
import { ModelingProgress } from './modeling-progress.jsx'
import { ModelViewer } from './model-viewer.jsx'
import { ImagePreview } from './preview.jsx'
import { PATH, fileURL, request } from './api.js'
import { zh, en } from './locales.js'
import css from './styles.css'

const PRINT_LENGTH_MM = 100
const ACTIVE = new Set(['queued','running','cancelling'])
const sourceValue = source => JSON.stringify(source)
const artifactSource = (job,name) => ({kind:'artifact',id:job.id,name})
const shortModel = model => model.slice(model.lastIndexOf('/')+1)
const modelValue = selection => JSON.stringify({provider:selection.provider,model:selection.model})
const optionalNumber = value => value.trim()===''?undefined:Number(value)
function Photo({ project, photo, t, disabled, remove }) {
  const [failed,setFailed]=React.useState(false)
  return <article className="ai-photo">{failed?<div className="ai-photo-image">{t('PREVIEW_FAILED')}</div>:<ImagePreview project={project} source={{kind:'photo',id:photo.id}} label={photo.name} onError={()=>setFailed(true)}/>}<button type="button" className="ai-photo-remove" disabled={disabled} onClick={remove} title={t('removePhoto')} aria-label={t('removePhotoNamed',{name:photo.name})}><span aria-hidden="true">×</span></button></article>
}
function Workbench({ ctx, memory }) {
  const locale = React.useSyncExternalStore(listener=>ctx.locale.subscribe(listener),()=>ctx.locale.getSnapshot()).active
  const t=(key,values={})=>Object.entries(values).reduce((text,[name,value])=>text.replaceAll(`{${name}}`,String(value)),(locale==='en'?en:zh)[key]??zh.OPERATION_FAILED)
  const lifetime=React.useMemo(()=>new AbortController(),[])
  const [projects,setProjects]=React.useState([]),[selected,setSelected]=React.useState(memory.selected??'')
  const [project,setProject]=React.useState(null),[workflow,setWorkflow]=React.useState(null),[limits,setLimits]=React.useState(null)
  const [loading,setLoading]=React.useState(true),[busy,setBusy]=React.useState(false),[error,setError]=React.useState(''),[progress,setProgress]=React.useState(null)
  const [creating,setCreating]=React.useState(false),[newName,setNewName]=React.useState(''),[directory,setDirectory]=React.useState('')
  const pendingDownload=React.useRef(null)
  const [expanded,setExpanded]=React.useState(false)
  const modelControl=React.useRef(null),[modelReady,setModelReady]=React.useState(false)
  const bindModelControl=React.useCallback(control=>{modelControl.current=control;setModelReady(!!control)},[])
  const previewDialog=React.useRef(null)
  React.useEffect(()=>{
    const dialog=previewDialog.current
    if(expanded&&!dialog.open)dialog.showModal()
    else if(!expanded&&dialog.open)dialog.close()
  },[expanded])
  const [modelingSelection,setModelingSelection]=React.useState(memory.modelingSelection??'')
  React.useEffect(()=>{memory.modelingSelection=modelingSelection},[modelingSelection])
  const [previewMode,setPreviewMode]=React.useState(null)
  const [visiblePhotos,setVisiblePhotos]=React.useState(6)
  const [drafts,setDrafts]=React.useState(()=>memory.drafts??{})
  const {brief='',planShape='reference',diameter='',buildingLength='',buildingWidth='',storeys='',storeyHeight=''}=drafts[selected]??{}
  React.useEffect(()=>{memory.drafts=drafts},[drafts,memory])
  const updateDraft=(key,value)=>setDrafts(previous=>({...previous,[selected]:{...previous[selected],[key]:value}}))
  const photoInput=React.useRef(null),selectedRef=React.useRef(selected)
  selectedRef.current=selected
  const alive=()=>!lifetime.signal.aborted
  const json=async(url=PATH,init={})=>(await request(url,{...init,signal:lifetime.signal})).json()
  const refreshList=async()=>{const value=await json()
    const projects=value.projects.toReversed()
    if(alive()){setProjects(projects);setLimits(value.limits)}
    return projects}
  const refreshProject=async id=>{if(!id)return;const value=await json(`${PATH}?project=${encodeURIComponent(id)}`);if(alive()&&selectedRef.current===id)setProject(value)}
  const checkEngines=async()=>{
    const flow=await json(`${PATH}?workflow=1`)
    if(alive()){
      setWorkflow(flow)
      setModelingSelection(previous=>{
        const models=uniqueModelChoices(flow.modeling.models??[],previous?JSON.parse(previous):flow.modeling.defaultSelection)
        return models.some(model=>modelValue(model)===previous)?previous:flow.modeling.defaultSelection&&models.some(model=>modelValue(model)===modelValue(flow.modeling.defaultSelection))?modelValue(flow.modeling.defaultSelection):''
      })
    }
  }
  const operation=async task=>{setBusy(true);setError('');try{await task()}catch(error){if(alive())setError(error.message)}finally{if(alive()){setBusy(false);setProgress(null)}}}
  React.useEffect(()=>{
    void Promise.all([refreshList(),checkEngines()]).then(([items])=>{if(alive()&&!memory.selected&&items[0])setSelected(items[0].id)})
      .catch(error=>{if(alive())setError(error.message)}).finally(()=>{if(alive())setLoading(false)})
    return()=>lifetime.abort()
  },[])
  React.useEffect(()=>{
    memory.selected=selected;setProject(null);pendingDownload.current=null;setPreviewMode(null);setVisiblePhotos(6)
    let stopped=false,timer
    const poll=async()=>{try{await refreshProject(selected)}catch(error){if(!stopped&&alive())setError(error.message)}if(!stopped&&alive()&&selected)timer=setTimeout(poll,2000)}
    void poll();return()=>{stopped=true;clearTimeout(timer)}
  },[selected])
  const action=async(action,extra={})=>{
    const result=await json(PATH,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,project:selected,...extra})})
    await refreshProject(selected);await refreshList()
    return result
  }
  const pickDirectory=()=>operation(async()=>{
    const picker=globalThis.__DSH_DIRECTORY_PICKER__,value=picker?await picker.pick():await ctx.uiWorkspace.pickDirectory()
    if(value&&alive())setDirectory(value)
  })
  const create=()=>operation(async()=>{
    if(!newName.trim()||!directory)throw new Error('nameRequired')
    const result=await json(PATH,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'create',name:newName,directory})})
    await refreshList();if(alive()){setSelected(result.id);setCreating(false);setNewName('');setDirectory('')}
  })
  const upload=files=>operation(async()=>{
    if(files.length+project.photos.length>limits.maxModelPhotos)throw new Error('MODELING_PHOTO_LIMIT')
    for(const [index,file] of files.entries()){
      if(file.size>limits.maxImageBytes)throw new Error('ASSET_TOO_LARGE')
      setProgress({current:index+1,total:files.length})
      await request(`${PATH}/upload?${new URLSearchParams({project:selected,name:file.name})}`,{method:'POST',body:file,signal:lifetime.signal})

      await refreshProject(selected)
    }
    await refreshList()
  })
  const download=(job,name)=>operation(async()=>{
    const blob=await(await request(fileURL(selected,artifactSource(job,name)),{signal:lifetime.signal})).blob()
    if(!alive()||selectedRef.current!==selected)return
    const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
  })
  const modelingPhotos=(project?.photos??[]).filter(photo=>['.jpg','.jpeg','.png'].includes(photo.extension))
  const activePhotoSelection=(project?.jobs??[]).find(job=>job.kind==='modeling'&&ACTIVE.has(job.status))?.inputs?.photos
  const chosenPhotos=(activePhotoSelection?.map(photo=>photo.id)??modelingPhotos.slice(0,limits?.maxModelPhotos??6).map(photo=>photo.id)).filter(id=>modelingPhotos.some(photo=>photo.id===id))

  const jobs=project?.jobs??[],assets=project?.assets??[],running=jobs.find(job=>ACTIVE.has(job.status))
  const completed=kind=>jobs.filter(job=>job.status==='completed'&&(job.kind??'reconstruction')===kind)
  const meshJobs=completedMeshJobs(jobs),organized=meshJobs.at(-1),rendered=completed('render').at(-1)
  const modelingChoices=uniqueModelChoices(workflow?.modeling?.models??[],modelingSelection?JSON.parse(modelingSelection):workflow?.modeling?.defaultSelection).map(model=>({id:modelValue(model),name:shortModel(model.name)}))
  const blocked=busy||!!running,mode=previewMode??(rendered&&jobs.indexOf(rendered)>jobs.indexOf(organized)?'render':'model')
  const design=limits?resolveDesign({planShape,diameter:planShape==='circular'?optionalNumber(diameter):undefined,
    length:planShape==='rectangular'?optionalNumber(buildingLength):undefined,width:planShape==='rectangular'?optionalNumber(buildingWidth):undefined,
    storeys:optionalNumber(storeys),storeyHeight:optionalNumber(storeyHeight)},limits):null
  const modelLoad=React.useCallback(async signal=>(await request(fileURL(selected,artifactSource(organized,'model.glb')),{signal})).arrayBuffer(),[selected,organized?.id])
  const staticModel=organized?.artifacts.find(file=>file.name==='model.glb')?.bytes>limits?.maxPreviewBytes
  const previewTabs=rendered&&<div className="ai-preview-tabs">{['model','render'].map(key=><button type="button" key={key} aria-pressed={mode===key} onClick={()=>setPreviewMode(key)}>{t(`${key}Preview`)}</button>)}</div>
  const previewContent=()=>{
    if(mode==='model'&&organized) {
      const thumbnail=organized.artifacts.some(file=>file.name==='model-view.png')
      return staticModel?<div className="ai-static-model"><p>{t('staticPreview')}</p>{thumbnail&&<ImagePreview project={selected} source={artifactSource(organized,'model-view.png')} label={t('modelPreview')} onError={setError}/>}</div>
        :<ModelViewer load={modelLoad} t={t} onControls={bindModelControl}/>
    }
    if(mode==='render'&&rendered)return <ImagePreview project={selected} source={artifactSource(rendered,rendered.artifacts.find(item=>/^render\.(png|jpg|webp|gif)$/.test(item.name)).name)} label={t('renderPreview')} onError={setError}/>
    return <div className="ai-preview-empty">{t('stageOutputEmpty')}</div>
  }
  const preparedSource=organized&&artifactSource(organized,'model.glb')
  const prepareDownload=(kind,options,filename)=>operation(async()=>{
    const job=await action(kind,{options})
    if(alive()&&selectedRef.current===selected)pendingDownload.current={jobId:job.id,filename}
  })
  const formatButton=format=>{
    const filename='model.'+format
    const cad=format==='dwg'||format==='skp'
    const job=cad?completed('cad').findLast(item=>item.inputs.format===format&&(format!=='dwg'||item.summary?.layerNaming==='component'||!workflow?.cad?.dwg)&&sourceValue(item.inputs.source)===sourceValue(preparedSource)):organized
    const ready=job?.artifacts.some(file=>file.name===filename)
    const available=ready||(cad&&preparedSource&&workflow?.cad?.[format]&&workflow?.blender.available)
    const label=t('downloadFormat',{format:t('format_'+format)})
    const hint=format==='dwg'&&!ready&&workflow&&!workflow.cad.dwg?'odaRequired':'formatHint_'+format
    return <button key={format} type="button" disabled={blocked||!available} title={t(hint)}
      onClick={()=>ready?download(job,filename):prepareDownload('cad',{source:preparedSource,format},filename)}>{label}</button>
  }
  const imported=assets.findLast(asset=>asset.kind==='model')
  const printSource=preparedSource??(imported&&{kind:'asset',id:imported.id})
  const latestPrint=printSource&&completed('print').findLast(job=>{
    const source=job.inputs.source
    return source.kind===printSource.kind&&source.id===printSource.id&&source.name===printSource.name
      &&job.inputs.lengthMm===PRINT_LENGTH_MM&&job.artifacts.some(file=>file.name==='print.stl')
  })
  const exportPrint=()=>latestPrint?download(latestPrint,'print.stl'):prepareDownload('print',{source:printSource,lengthMm:PRINT_LENGTH_MM},'print.stl')
  React.useEffect(()=>{
    if(busy||project?.id!==selected||!pendingDownload.current)return
    const {jobId,filename}=pendingDownload.current
    const job=project.jobs.find(item=>item.id===jobId)
    if(!job||ACTIVE.has(job.status))return
    pendingDownload.current=null
    if(job.status==='completed')void download(job,filename)
  },[project,busy,selected])
  const latestJob=jobs.at(-1)
  const recoveryCandidate = project?.id===selected && !running && latestJob?.kind==='modeling' &&
    ['failed','cancelled','interrupted'].includes(latestJob.status) ? latestJob.id : null
  const [reusableJob,setReusableJob]=React.useState(null)
  React.useEffect(()=>{
    const controller=new AbortController()
    setReusableJob(null)
    if(recoveryCandidate){
      const params=new URLSearchParams({project:selected,retryFor:recoveryCandidate})
      void request(PATH+'?'+params,{signal:controller.signal}).then(response=>response.json()).then(result=>{
        if(!controller.signal.aborted&&result.available)setReusableJob(recoveryCandidate)
      }).catch(error=>{if(!controller.signal.aborted)setError(error.message)})
    }
    return ()=>controller.abort()
  },[selected,recoveryCandidate])
  const canRetryModel = !!recoveryCandidate && reusableJob===recoveryCandidate
  const modelProgress = (running ?? latestJob)?.kind === 'modeling' &&
    (running || latestJob.status === 'completed') ? (running ?? latestJob) : null
  const activeControls = running && <>
    {running.sessionId && <button type="button" onClick={()=>ctx.uiWorkspace.openSession(running.sessionId)}>{t('openModelingSession')}</button>}
    <button type="button" disabled={busy || running.status==='cancelling'} onClick={()=>operation(()=>action('cancel'))}>{t('stop')}</button>
  </>

  return <section className="ai-root"><style>{css}</style>
    <header className="ai-header" data-window-drag><h1>{t('title')}</h1></header>
    <div className="ai-content"><div className="ai-toolbar"><SearchPicker items={projects} label={t('project')} placeholder={t('choose')} searchLabel={t('searchProjects')} emptyLabel={t('noProjectsMatch')} value={selected} onChange={id=>{setSelected(id);setError('')}} disabled={busy} t={t}/><div className="ai-row"><button type="button" disabled={busy} onClick={()=>setCreating(!creating)}>{t('newProject')}</button></div></div>
    {error&&<div className="ai-notice ai-error" role="alert"><span>{t(error)}</span>{error!=='MODEL_RETRY_UNAVAILABLE'&&<button type="button" disabled={busy} onClick={()=>operation(async()=>{await refreshList();await refreshProject(selected);await checkEngines()})}>{t('retry')}</button>}</div>}
    {creating&&<form className="ai-card ai-create" onSubmit={event=>{event.preventDefault();create()}}><label>{t('projectName')}<input required maxLength={120} disabled={busy} value={newName} onChange={event=>setNewName(event.target.value)}/></label><label>{t('directory')}<div className="ai-row"><input readOnly value={directory}/><button type="button" disabled={busy} onClick={pickDirectory}>{t('pick')}</button></div></label><div className="ai-actions"><button type="button" disabled={busy} onClick={()=>setCreating(false)}>{t('cancel')}</button><button className="ai-primary" disabled={busy||!newName.trim()||!directory}>{t('create')}</button></div></form>}

    {loading?<div className="ai-empty" role="status">{t('loading')}</div>:!selected?<div className="ai-empty"><h2>{t('empty')}</h2><p>{t('emptyHint')}</p><button type="button" className="ai-primary" onClick={()=>setCreating(true)}>{t('newProject')}</button></div>:project?.id!==selected?<div className="ai-empty">{t('loading')}</div>:<>
      {progress&&<p role="status">{t('importing',progress)}</p>}
      <div className="ai-workspace"><div className="ai-stages">
      <section className="ai-card ai-stage"><h2>{t('photoStage')}</h2>
        <div className="ai-section-title"><span>{t('modelingPhotos',{selected:chosenPhotos.length,max:limits?.maxModelPhotos??6})}</span><button type="button" disabled={blocked} onClick={()=>photoInput.current.click()}>{t('import')}</button><input ref={photoInput} type="file" hidden multiple accept=".jpg,.jpeg,.png" onChange={event=>{const files=[...event.target.files];event.target.value='';if(files.length)upload(files)}}/></div>
        {modelingPhotos.length>0?<div className="ai-photos">{modelingPhotos.slice(0,visiblePhotos).map(photo=><Photo key={photo.id} project={selected} photo={photo} t={t} disabled={blocked} remove={()=>operation(()=>action('removePhoto',{photo:photo.id}))}/>)}</div>:<div className="ai-photo-empty"><p>{t('noPhotos')}</p><button type="button" disabled={blocked} onClick={()=>photoInput.current.click()}>{t('import')}</button></div>}
        {modelingPhotos.length>visiblePhotos&&<button type="button" className="ai-more" onClick={()=>setVisiblePhotos(count=>count+6)}>{t('more')}</button>}
        {modelingPhotos.length>(limits?.maxModelPhotos??6)&&<p className="ai-error-text">{t('MODELING_PHOTO_LIMIT')}</p>}
        <label>{t('modelingBrief')}<textarea rows={4} maxLength={limits?.maxPromptLength??5000} value={brief} disabled={blocked} placeholder={t('modelingBriefPlaceholder')} onChange={event=>updateDraft('brief',event.target.value)}/></label>
        <label>{t('buildingShape')}<select value={planShape} disabled={blocked} onChange={event=>updateDraft('planShape',event.target.value)}>{['reference','rectangular','circular','custom'].map(shape=><option key={shape} value={shape}>{t(`shape_${shape}`)}</option>)}</select></label>
        {planShape==='rectangular'&&<div className="ai-form-row"><label>{t('buildingLength')}<input type="number" min="0.1" step="any" value={buildingLength} placeholder={t('unspecifiedDimension')} disabled={blocked} onChange={event=>updateDraft('buildingLength',event.target.value)}/></label><label>{t('buildingWidth')}<input type="number" min="0.1" step="any" value={buildingWidth} placeholder={t('unspecifiedDimension')} disabled={blocked} onChange={event=>updateDraft('buildingWidth',event.target.value)}/></label></div>}
        {planShape==='circular'&&<label>{t('buildingDiameter')}<input type="number" min="0.1" step="any" value={diameter} placeholder={t('unspecifiedDimension')} disabled={blocked} onChange={event=>updateDraft('diameter',event.target.value)}/></label>}
        <details className="ai-scale-details"><summary>{t('optionalStoreys')}</summary><div className="ai-form-row"><label>{t('buildingStoreys')}<input type="number" min="1" step="1" value={storeys} placeholder={t('unspecifiedDimension')} disabled={blocked} onChange={event=>updateDraft('storeys',event.target.value)}/></label><label>{t('buildingStoreyHeight')}<input type="number" min="0.1" step="any" value={storeyHeight} placeholder={t('unspecifiedDimension')} disabled={blocked} onChange={event=>updateDraft('storeyHeight',event.target.value)}/></label></div></details>
        {limits&&!design&&<p className="ai-error-text" role="alert">{t('invalidDesignScale')}</p>}
        <div className="ai-actions"><SearchPicker compact items={modelingChoices} value={modelingSelection} onChange={setModelingSelection} label={t('modelingModelLabel')} placeholder={t('chooseModelingModel')} searchLabel={t('searchModelingModels')} emptyLabel={t('noModelingModels')} disabled={blocked}/><button type="button" className="ai-primary" disabled={blocked||!design||!modelingSelection||!workflow?.modeling?.available||!workflow?.modeling?.imageAvailable||!workflow?.blender.available||!chosenPhotos.length||modelingPhotos.length>(limits?.maxModelPhotos??6)} onClick={()=>operation(async()=>{await action('modeling',{options:{...design,modelSelection:JSON.parse(modelingSelection),brief:brief.trim()||t('defaultPhotoBrief'),inputMode:'photo',photos:chosenPhotos}});setPreviewMode('model')})}>{t('generate3DModel')}</button></div>
        {modelProgress && <ModelingProgress job={modelProgress} t={t}>{activeControls}</ModelingProgress>}
        {running && !modelProgress && <div className="ai-task-status"><span role="status">{t(running.status==='cancelling'?'cancelling':running.stage)}</span>{activeControls}</div>}
        {!running&&(latestJob?.status==='failed'||canRetryModel)&&<div className="ai-task-feedback">
          {latestJob.status==='failed'&&<p className="ai-error-text" role="alert">{t(latestJob.error)}</p>}
          {canRetryModel&&<button type="button" disabled={busy} onClick={()=>operation(async()=>{try{await action('retryModel',{job:latestJob.id});setPreviewMode('model')}catch(error){if(error.message==='MODEL_RETRY_UNAVAILABLE')setReusableJob(null);throw error}})}>{t('retrySavedModel')}</button>}
        </div>}
      </section>
      </div><aside className="ai-preview-panel"><div className="ai-card"><div className="ai-preview-heading"><h2>{t('workspacePreview')}</h2><div className="ai-preview-tools">{mode==='model'&&<button type="button" disabled={!modelReady} onClick={()=>modelControl.current.reset()}>{t('resetView')}</button>}<button type="button" onClick={()=>setExpanded(true)}>{t('expandPreview')}</button></div></div>{previewTabs}
        {!expanded&&previewContent()}
        <div className="ai-result-actions">
          {['blend','dwg','skp'].map(formatButton)}
          <button type="button" disabled={blocked||!(latestPrint||printSource&&workflow?.blender.available)} title={t('stlSizeHint',{length:PRINT_LENGTH_MM})} onClick={exportPrint}>{t('downloadFormat',{format:'STL'})}</button>
        </div>
        {mode==='render'&&rendered&&<button type="button" disabled={busy} onClick={()=>download(rendered,rendered.artifacts.find(file=>/^render\.(png|jpg|webp|gif)$/.test(file.name)).name)}>{t('downloadRendering')}</button>}

      </div></aside></div>
    </>}
    </div><dialog ref={previewDialog} className="ai-preview-dialog" aria-labelledby="ai-expanded-preview-title" onClose={()=>setExpanded(false)} onClick={event=>{if(event.target===event.currentTarget){const rect=event.currentTarget.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)setExpanded(false)}}}>
      <div className="ai-preview-heading"><h2 id="ai-expanded-preview-title">{t('workspacePreview')}</h2><div className="ai-preview-tools">{mode==='model'&&<button type="button" disabled={!modelReady} onClick={()=>modelControl.current.reset()}>{t('resetView')}</button>}<button type="button" autoFocus onClick={()=>setExpanded(false)}>{t('closePreview')}</button></div></div>
      {previewTabs}
      <div className="ai-expanded-body">{expanded&&previewContent()}</div>
      <p className="ai-muted ai-help">{t('expandedPreviewHint')}</p>
    </dialog></section>
}
function PanelIcon({ size=20 }) { return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><rect x="3" y="5" width="18" height="15" rx="2"/><circle cx="8" cy="10" r="1.5"/><path d="m3 17 5-4 4 3 4-6 5 7"/></svg> }
/** Required native shell services. */
export const inject=['slots','locale','uiWorkspace']
/** @param {object} ctx - Browser plugin context. */
export function apply(ctx) {
  const memory={}
  ctx.effect(()=>ctx.locale.register('architectureImaging',{zh,en}),'architecture-imaging: locale')
  ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:'architecture-imaging',inject:()=>({ctx,memory})},Workbench))
  ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({name:'sidebar.panellist',id:'architecture-imaging',order:6,locale:'architectureImaging',label:()=>ctx.locale.bind('architectureImaging')('title')},PanelIcon))
}
