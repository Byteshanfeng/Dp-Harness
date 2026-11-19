/** Interactive GLB mesh preview; no generated raster substitutes for the model. */
import React from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'

function disposeModel(object) {
  object?.traverse(node=>{
    node.geometry?.dispose()
    for(const material of Array.isArray(node.material)?node.material:node.material?[node.material]:[]){
      for(const value of Object.values(material))if(value?.isTexture)value.dispose()
      material.dispose()
    }
  })
}
/** @param {object} props - Authenticated GLB loader, localized copy and a stable onControls callback receiving reset controls when ready or null on teardown. @returns {React.ReactNode} A rotatable mesh view. */
export function ModelViewer({load,t,onControls}) {
  const root=React.useRef(null),reset=React.useRef(null)
  const [error,setError]=React.useState('')
  React.useEffect(()=>{
    const controller=new AbortController()
    let renderer,controls,model,grid,observer,frame,environment
    setError('');onControls(null)
    const run=async()=>{
      const data=await load(controller.signal)
      if(controller.signal.aborted)return
      const gltf=await new GLTFLoader().parseAsync(data,'')
      model=gltf.scene
      if(controller.signal.aborted){disposeModel(model);model=null;return}
      model.updateMatrixWorld(true)
      const box=new THREE.Box3().setFromObject(model),center=box.getCenter(new THREE.Vector3()),size=box.getSize(new THREE.Vector3()).length()
      if(box.isEmpty()||!Number.isFinite(size)||size<=0)throw new Error('Empty GLB model')
      model.position.sub(center)
      const scene=new THREE.Scene();scene.add(model)
      scene.add(new THREE.HemisphereLight(0xf0f4ff,0x4c5261,.6))
      const light=new THREE.DirectionalLight(0xffffff,2);light.position.set(size,size*2,size);scene.add(light)
      const camera=new THREE.PerspectiveCamera(40,1,size/10000,size*100)
      renderer=new THREE.WebGLRenderer({antialias:true,alpha:true})
      renderer.toneMapping=THREE.ACESFilmicToneMapping
      const room=new RoomEnvironment(),generator=new THREE.PMREMGenerator(renderer)
      try{environment=generator.fromScene(room);scene.environment=environment.texture;scene.environmentIntensity=.6}
      finally{room.dispose();generator.dispose()}
      renderer.setPixelRatio(Math.min(window.devicePixelRatio,2));root.current.appendChild(renderer.domElement)
      controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=true
      grid=new THREE.GridHelper(size*1.5,10,0x7d8da7,0x48546b);grid.position.y=box.min.y-center.y
      grid.material.transparent=true;grid.material.opacity=.25;scene.add(grid)
      let fitDistance=0
      reset.current=()=>{camera.position.set(1,.75,1).normalize().multiplyScalar(fitDistance);controls.target.set(0,0,0);controls.update()}
      const resize=()=>{
        const{width,height}=root.current.getBoundingClientRect(),previousFit=fitDistance
        renderer.setSize(width,height);camera.aspect=Math.max(width,1)/Math.max(height,1);camera.updateProjectionMatrix()
        const vertical=THREE.MathUtils.degToRad(camera.fov),horizontal=2*Math.atan(Math.tan(vertical/2)*camera.aspect)
        fitDistance=size*.55/Math.sin(Math.min(vertical,horizontal)/2)
        if(previousFit)camera.position.sub(controls.target).multiplyScalar(fitDistance/previousFit).add(controls.target)
        else reset.current()
        controls.update()
      }
      observer=new ResizeObserver(resize);observer.observe(root.current);resize()
      const draw=()=>{controls.update();renderer.render(scene,camera);frame=requestAnimationFrame(draw)};draw();onControls({reset:()=>reset.current()})
    }
    void run().catch(error=>{if(!controller.signal.aborted){console.error(error);setError('PREVIEW_FAILED')}})
    return()=>{controller.abort();cancelAnimationFrame(frame);observer?.disconnect();controls?.dispose();disposeModel(model);grid?.geometry.dispose();grid?.material.dispose();environment?.dispose();renderer?.dispose();renderer?.domElement.remove();reset.current=null;onControls(null)}
  },[load,onControls])
  return <div className="ai-model-viewer"><div className="ai-model-canvas" ref={root}>{error&&<p role="alert">{t(error)}</p>}</div></div>
}
