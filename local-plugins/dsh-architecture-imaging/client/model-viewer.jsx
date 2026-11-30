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
    let renderer,controls,model,grid,ground,observer,frame,environment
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
      model.traverse(node=>{
        if(node.isMesh){
          node.castShadow=true
          node.receiveShadow=true
          for(const mat of Array.isArray(node.material)?node.material:node.material?[node.material]:[]){
            if(mat.map)mat.map.anisotropy=4
            if(mat.emissiveMap)mat.emissiveMap.anisotropy=4
          }
        }
      })
      const scene=new THREE.Scene();scene.add(model)
      scene.add(new THREE.HemisphereLight(0xf3f7ff,0x3c4352,.75))
      const light=new THREE.DirectionalLight(0xfff8ed,2.4)
      light.position.set(size*1.1,size*1.9,size*1.05)
      light.castShadow=true
      light.shadow.mapSize.set(2048,2048)
      light.shadow.camera.near=size*.1
      light.shadow.camera.far=size*5
      const frustum=size*.72
      light.shadow.camera.left=-frustum;light.shadow.camera.right=frustum
      light.shadow.camera.top=frustum;light.shadow.camera.bottom=-frustum
      light.shadow.bias=-.00035;light.shadow.normalBias=.015
      scene.add(light)
      const fill=new THREE.DirectionalLight(0xd6e6ff,.85)
      fill.position.set(-size*1.2,size*.9,-size*.9)
      scene.add(fill)
      const rim=new THREE.DirectionalLight(0xffe9d2,.45)
      rim.position.set(-size*.3,size*1.3,-size*1.4)
      scene.add(rim)
      const camera=new THREE.PerspectiveCamera(38,1,size/10000,size*100)
      renderer=new THREE.WebGLRenderer({antialias:true,alpha:true,powerPreference:'high-performance'})
      renderer.toneMapping=THREE.ACESFilmicToneMapping
      renderer.toneMappingExposure=1.08
      renderer.shadowMap.enabled=true
      renderer.shadowMap.type=THREE.PCFSoftShadowMap
      const room=new RoomEnvironment(),generator=new THREE.PMREMGenerator(renderer)
      try{environment=generator.fromScene(room);scene.environment=environment.texture;scene.environmentIntensity=.72}
      finally{room.dispose();generator.dispose()}
      renderer.setPixelRatio(Math.min(window.devicePixelRatio,2));root.current.appendChild(renderer.domElement)
      controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=true;controls.dampingFactor=.08
      const baseY=box.min.y-center.y
      ground=new THREE.Mesh(
        new THREE.CircleGeometry(size*1.15,64),
        new THREE.ShadowMaterial({opacity:.26})
      )
      ground.rotation.x=-Math.PI/2;ground.position.y=baseY-.001*size;ground.receiveShadow=true
      scene.add(ground)
      grid=new THREE.GridHelper(size*1.6,16,0x7d8da7,0x48546b);grid.position.y=baseY
      grid.material.transparent=true;grid.material.opacity=.22;scene.add(grid)
      let fitDistance=0
      const span=box.getSize(new THREE.Vector3())
      const towerWeight=THREE.MathUtils.clamp(span.y/Math.max(span.x,span.z)-1,0,1)
      const view=new THREE.Vector3(1-.74*towerWeight,.75-.55*towerWeight,1).normalize()
      reset.current=()=>{camera.position.copy(view).multiplyScalar(fitDistance);controls.target.set(0,0,0);controls.update()}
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
    return()=>{controller.abort();cancelAnimationFrame(frame);observer?.disconnect();controls?.dispose();disposeModel(model);ground?.geometry.dispose();ground?.material.dispose();grid?.geometry.dispose();grid?.material.dispose();environment?.dispose();renderer?.dispose();renderer?.domElement.remove();reset.current=null;onControls(null)}
  },[load,onControls])
  return <div className="ai-model-viewer"><div className="ai-model-canvas" ref={root}>{error&&<p role="alert">{t(error)}</p>}</div></div>
}
