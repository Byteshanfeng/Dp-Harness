/** Bounded, authenticated image preview with a component-owned object URL. */
import React from 'react'
import { request, fileURL } from './api.js'

/** @param {object} props - Project file reference and localized label. @returns {React.ReactNode} Image preview. */
export function ImagePreview({ project, source, label, onError }) {
  const [url,setURL] = React.useState(null)
  React.useEffect(()=>{
    const controller=new AbortController();let objectURL
    setURL(null)
    void request(fileURL(project,source),{signal:controller.signal}).then(response=>response.blob()).then(blob=>{
      if (!controller.signal.aborted) { objectURL=URL.createObjectURL(blob);setURL(objectURL) }
    }).catch(error=>{if(!controller.signal.aborted)onError(error.message)})
    return()=>{controller.abort();if(objectURL)URL.revokeObjectURL(objectURL)}
  },[project,source.kind,source.id,source.name])
  return url ? <img className="ai-result-image" src={url} alt={label}/> : <div className="ai-preview-empty" aria-label={label}>…</div>
}
