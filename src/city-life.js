import {createSignals} from './signals.js';
import * as THREE from 'three';
import {makePath,samplePath,nearestSegment} from './motion.js';
import {pointInPoly} from './geo.js';
import {createPerson,busGeometry,railGeometry} from './models.js';
import {createCrowd,contactShadowMaterial,shadowQuad} from './crowd.js';

/** Metres of clear road a vehicle keeps behind the one ahead, including across a segment join. */
const FOLLOW_METRES = 6;
/** Drop only degenerate edges; short OSM gaps (under 8 m) must stay so one-ways stay connected. */
const MIN_EDGE_METRES = 0.5;

function forwardPool(agent) {
  const choices = agent.s.next || [];
  if (!choices.length) return null;
  const named = agent.s.name ? choices.filter((next) => next.name === agent.s.name) : [];
  return named.length ? named : choices;
}

/** Stay on the named street when it continues; otherwise spread across the exits. */
export function chooseNext(agent) {
  const pool = forwardPool(agent);
  if (!pool) return agent.s.reverse || null;
  agent.hops = (agent.hops + 1) >>> 0;
  return pool[(agent.seed + agent.hops) % pool.length];
}

/** The segment chooseNext would enter, without consuming a hop. */
function peekNext(agent) {
  const pool = forwardPool(agent);
  if (!pool) return agent.s.reverse || null;
  return pool[(agent.seed + ((agent.hops + 1) >>> 0)) % pool.length];
}

/** Sidewalk traffic waits with the light, a few metres short of the stop line. */
export function pedestrianShouldWait(segment, distanceToEnd, signalOpen) {
  return distanceToEnd >= 0 && distanceToEnd < 9 && !!segment?.signal && !signalOpen;
}

export const person=createPerson;
const vehicleCache={};
let vehicleMat;
export function vehicle(color=0xe4b63f,rail=false){
  const key=rail?'rail':'bus';
  vehicleCache[key]||=rail?railGeometry():busGeometry();
  vehicleMat||=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.45,metalness:.15});
  const root=new THREE.Group();
  root.add(new THREE.Mesh(vehicleCache[key],vehicleMat));
  return root;
}
/** Lateral offset (to the right of travel) of a lane on this segment. */
export function laneOffset(s,lane){
  if(s.half===undefined)return 1.7;
  const drive=Math.max(1.5,s.half-s.parking),w=2*drive/Math.max(1,s.lanes);
  if(s.oneway)return -drive+w*(lane%s.lanes+.5);
  const per=Math.max(1,Math.floor(s.lanes/2));
  return Math.min(drive-.9,w*(lane%per+.5));
}
export function createCityLife(data,yFn,waterIndex,scene,constrained,streetData=null,collision=null,street=null){
  const hits=collision||buildingIndex(data.buildings);
  const segments=[];
  for(const s of streetData?.roads?.length ? streetData.roads.filter(r=>!r.bridge&&!r.tunnel).map(r=>({...r,r:({primary:5,secondary:4,tertiary:3}[r.highway]||3)})) : data.streets||[]){if(s.r<3)continue;for(let i=1;i<s.c.length;i++){
    const a=s.c[i-1],b=s.c[i],length=Math.hypot(b[0]-a[0],b[1]-a[1]);
    if(length<MIN_EDGE_METRES||waterIndex.inside(...a)||waterIndex.inside(...b)||waterIndex.inside((a[0]+b[0])/2,(a[1]+b[1])/2))continue;
    const shape=s.half===undefined?{}:{half:s.half,walk:s.walk,lanes:Math.max(1,s.lanes),parking:s.parking,fast:s.fast,oneway:s.oneway==='yes'};
    if(s.oneway!=='-1')segments.push({a,b,rank:s.r,length,path:makePath([a,b]),name:s.name||'',...shape});
    if(s.oneway!=='yes'&&s.oneway!=='1')segments.push({a:b,b:a,rank:s.r,length,path:makePath([b,a]),name:s.name||'',...shape});
  }}
  const junctions=new Map();
  const nodeKey=p=>`${Math.round(p[0])},${Math.round(p[1])}`;
  for(const s of segments){const key=nodeKey(s.a);if(!junctions.has(key))junctions.set(key,[]);junctions.get(key).push(s);}
  for(const s of segments){const outgoing=junctions.get(nodeKey(s.b))||[];s.next=outgoing.filter(n=>nodeKey(n.b)!==nodeKey(s.a));s.reverse=outgoing.find(n=>nodeKey(n.b)===nodeKey(s.a));}
  const signals=createSignals(streetData?.signals,segments,yFn,scene,street);
  const root=new THREE.Group();scene.add(root);
  const count=Math.min(constrained?160:street?360:540,segments.length),dummy=new THREE.Object3D();
  const walkable=street?segments.filter(s=>!s.fast):segments;
  const agents=Array.from({length:count},(_,i)=>({s:segments[(i*47)%segments.length],d:(i*.618%1),speed:6+i%7,velocity:0,seed:i*17+3,hops:0,lane:i%3}));
  const people=[];for(let i=0;i<(street?(constrained?60:220):(constrained?35:100));i++){
    const s=walkable[(i*31)%walkable.length];if(!s)break;
    // A light stand-in per pedestrian; the crowd renderer draws them all at once.
    const mesh=new THREE.Object3D(),limb=new THREE.Object3D();mesh.add(limb);
    mesh.userData.gait=(t,moving)=>{limb.rotation.x=moving?Math.sin(t)*.55:0;};
    people.push({mesh,limb,s,d:(i*.713%1),speed:.9+i%4*.15,seed:i*13+1,hops:0,phase:i,moving:false});
  }
  const crowd=createCrowd(root,count,people.length);
  dummy.rotation.order='YXZ';
  let focus=null,respawn=0;
  const near=(list,radius)=>list.filter(s=>Math.abs(s.a[0]-focus.x)<radius&&Math.abs(s.a[1]-focus.z)<radius);
  let nearCars=[],nearWalk=[],nearAt=null;
  // Keep the population around the viewer so streets look busy wherever you are.
  function populate(force){
    if(!street||!focus)return;
    if(!nearAt||force||Math.hypot(nearAt.x-focus.x,nearAt.z-focus.z)>120){
      nearAt={x:focus.x,z:focus.z};nearCars=near(segments,650);nearWalk=near(walkable,260);
      if(nearWalk.length<4)nearWalk=near(walkable,600);
    }
    const move=(list,pool,radius,budget)=>{for(const a of list){if(budget<=0||!pool.length)return;
      if(Math.hypot(a.s.a[0]-focus.x,a.s.a[1]-focus.z)<radius)continue;
      respawn=(respawn*1103515245+12345)&0x7fffffff;
      a.s=pool[respawn%pool.length];a.d=(respawn%997)/997;a.x=undefined;a.velocity=a.speed;budget--;}};
    move(agents,nearCars,900,force?1e9:12);move(people,nearWalk,420,force?1e9:8);
  }
  let queues=new Map();
  function tailMetres(segment){
    const queued=queues.get(segment);
    if(!queued?.length)return Infinity;
    let tail=Infinity;
    for(const other of queued)tail=Math.min(tail,other.d*segment.length);
    return tail;
  }
  function leaderGap(agent){
    const next=peekNext(agent);
    if(!next)return Infinity;
    const tail=tailMetres(next);
    if(!Number.isFinite(tail))return Infinity;
    return (1-agent.d)*agent.s.length+tail;
  }
  function advance(a,dt,time=null,gap=Infinity){
    let distance=a.speed*dt;
    if(time!==null){const toLine=(1-a.d)*a.s.length-8;
      const stop=toLine>=0&&!signals.canPass(a.s,time,toLine);
      const available=Math.max(0,Math.min(gap-FOLLOW_METRES,stop?toLine:Infinity));
      const desired=Math.min(a.speed,Math.sqrt(2*3.5*available));
      a.velocity=THREE.MathUtils.damp(a.velocity,desired,3,dt);distance=Math.min(available,a.velocity*dt);
    }
    a.d+=distance/a.s.length;
    let guard=0;
    while(a.d>1&&guard++<4){
      const extra=(a.d-1)*a.s.length;
      const next=peekNext(a);
      if(!next){a.d=1;a.velocity=0;break;}
      if(time!==null){
        const tail=tailMetres(next);
        const room=Number.isFinite(tail)?tail-FOLLOW_METRES:Infinity;
        if(extra>room){
          if(!(room>0)){a.d=1;a.velocity=0;break;}
          a.s=chooseNext(a);a.d=room/a.s.length;break;
        }
      }
      a.s=chooseNext(a);a.d=extra/a.s.length;
    }
    if(a.d>1)a.d=1;
    return samplePath(a.s.path,a.d*a.s.length);}
  const walkY=street?(x,z)=>yFn(x,z)+street.lift(x,z):yFn;
  return {segments,root,signals,nearest:(x,z)=>nearestSegment(x,z,walkable.length?walkable:segments),
  setFocus(v,force=false,cam=null){focus=v;if(cam)crowd.setCamera(cam);if(force)populate(true);},
  update(dt,time,night){
    signals.update(time);
    populate(false);
    queues=new Map();for(const a of agents){if(!queues.has(a.s))queues.set(a.s,[]);queues.get(a.s).push(a);}
    for(const q of queues.values()){q.sort((a,b)=>b.d-a.d);q.forEach((a,i)=>a.gap=i?(q[i-1].d-a.d)*a.s.length:leaderGap(a));}
    crowd.begin();
    agents.forEach((a,i)=>{
      if(street&&a.d>=1&&!a.s.next.length&&!a.s.reverse&&nearCars.length){respawn=(respawn*1103515245+12345)&0x7fffffff;a.s=nearCars[respawn%nearCars.length];a.d=0;a.x=undefined;}
      const base=a.speed;if(a.s.fast)a.speed=base*2;
      const p=advance(a,dt,time,a.gap);a.speed=base;
      const off=laneOffset(a.s,a.lane),x=p.x-Math.cos(p.heading)*off,z=p.z+Math.sin(p.heading)*off;
      // Ease through corners so cars steer instead of snapping.
      if(a.x===undefined||Math.hypot(x-a.x,z-a.z)>12){a.ex=a.ez=0;a.h=p.heading;}
      else{const k=1-Math.exp(-dt*4);
        if(a.seg!==a.s){a.ex=a.x-x;a.ez=a.z-z;}
        a.ex*=1-k;a.ez*=1-k;a.h+=Math.atan2(Math.sin(p.heading-a.h),Math.cos(p.heading-a.h))*k;}
      a.seg=a.s;a.x=x+a.ex;a.z=z+a.ez;
      if(focus&&Math.hypot(a.x-focus.x,a.z-focus.z)>1000)return;
      const fx=Math.sin(a.h)*1.4,fz=Math.cos(a.h)*1.4,y0=yFn(a.x-fx,a.z-fz),y1=yFn(a.x+fx,a.z+fz);
      dummy.position.set(a.x,(y0+y1)/2,a.z);dummy.rotation.set(-Math.atan2(y1-y0,2.8),a.h,0);dummy.scale.set(1,1,1);dummy.updateMatrix();
      crowd.car(i,dummy.matrix);
    });
    people.forEach((a,i)=>{
      const distanceToEnd=(1-a.d)*a.s.length;
      const wait=pedestrianShouldWait(a.s,distanceToEnd,signals.canPass(a.s,time,distanceToEnd));
      const p=advance(a,wait?0:dt),side=a.s.half!==undefined?a.s.half+Math.min(a.s.walk*.6,1.2+(i%5)*.3):({3:4.7,4:6.2,5:8}[a.s.rank]||5.2),x=p.x+Math.cos(p.heading)*side,z=p.z-Math.sin(p.heading)*side;
      a.moving=!wait;if(a.moving)a.phase+=dt*a.speed*4.2;
      if(focus&&Math.hypot(x-focus.x,z-focus.z)>350)return;
      a.mesh.visible=!waterIndex.inside(x,z)&&!hits(x,z);a.mesh.position.set(x,walkY(x,z),z);a.mesh.rotation.y=p.heading;a.mesh.userData.gait(a.phase,a.moving);
      if(!a.mesh.visible)return;
      dummy.position.copy(a.mesh.position);dummy.rotation.set(0,p.heading,0);dummy.scale.setScalar(.94+(i%7)*.02);dummy.updateMatrix();
      crowd.person(i,dummy.matrix,a.moving?a.phase:0);
    });
    crowd.end(night);
  },pedestrians:people,vehicles:agents};
}
export function createWalker({camera,controls,canvas,scene,life,yFn,waterIndex,buildings,onExit,collision=null,street=null}){
  const avatar=person();avatar.traverse(o=>{o.castShadow=false;o.receiveShadow=true;});avatar.add(new THREE.Mesh(shadowQuad(1,1),contactShadowMaterial(.45)));
  const ground=street?(x,z)=>yFn(x,z)+street.lift(x,z):yFn;scene.add(avatar);avatar.visible=false;
  const keys=new Set(),position=new THREE.Vector3(),saved={};let active=false,yaw=0,pitch=street?.1:.28,gait=0;
  const hits=collision||buildingIndex(buildings);
  const blocked=(x,z)=>waterIndex.inside(x,z)||hits(x,z);
  const inBounds=(x,z)=>x>-4500&&x<8500&&z>-3900&&z<4500;
  function sidewalkSpot(s){
    const length=s.length||1,fx=(s.b[0]-s.a[0])/length,fz=(s.b[1]-s.a[1])/length,rx=-fz,rz=fx;
    for(const along of [0,6,-6,12,-12,18,-18]){
      const bx=s.x+fx*along,bz=s.z+fz*along;
      const w=s.half!==undefined?s.half+Math.max(1,s.walk*.5):6;
      for(const side of [w,-w,w+3,-w-3,9,-9,3,-3,0]){
        const px=bx+rx*side,pz=bz+rz*side;
        if(inBounds(px,pz)&&!blocked(px,pz))return [px,pz];
      }
    }
    return null;
  }
  function key(e,down){if(!active||/INPUT|SELECT|TEXTAREA/.test(e.target.tagName))return;if(['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','ShiftLeft','ShiftRight','Escape'].includes(e.code)){e.preventDefault();down?keys.add(e.code):keys.delete(e.code);if(down&&e.code==='Escape')onExit();}}
  window.addEventListener('keydown',e=>key(e,true));window.addEventListener('keyup',e=>key(e,false));window.addEventListener('blur',()=>keys.clear());
  let lookPointer=null;
  canvas.addEventListener('pointerdown',e=>{if(active&&lookPointer===null){lookPointer={id:e.pointerId,x:e.clientX,y:e.clientY};canvas.setPointerCapture(e.pointerId);}});
  canvas.addEventListener('pointermove',e=>{if(active&&lookPointer?.id===e.pointerId){yaw-=(e.clientX-lookPointer.x)*.005;pitch=THREE.MathUtils.clamp(pitch+(e.clientY-lookPointer.y)*.003,street?-.25:.08,.75);lookPointer.x=e.clientX;lookPointer.y=e.clientY;}});
  for(const event of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(event,e=>{if(lookPointer?.id===e.pointerId)lookPointer=null;});
  document.querySelectorAll('[data-walk-key]').forEach(b=>{b.addEventListener('pointerdown',e=>{e.preventDefault();b.setPointerCapture(e.pointerId);keys.add(b.dataset.walkKey);});for(const event of ['pointerup','pointercancel','lostpointercapture'])b.addEventListener(event,()=>keys.delete(b.dataset.walkKey));});
  const api={get active(){return active;},enter(x,z){const s=life.nearest(x,z);if(!s)return;
    const spot=sidewalkSpot(s);if(!spot)return;
    if(!active){saved.position=camera.position.clone();saved.target=controls.target.clone();}
    const [sx,sz]=spot;
    position.set(sx,ground(sx,sz),sz);yaw=Math.atan2(s.b[0]-s.a[0],s.b[1]-s.a[1]);
    camera.position.set(sx-Math.sin(yaw)*7,position.y+4,sz-Math.cos(yaw)*7);active=true;avatar.visible=true;controls.enabled=false;camera.near=.15;camera.updateProjectionMatrix();keys.clear();
    document.body.classList.add('walking');
  },exit(){if(!active)return;active=false;avatar.visible=false;keys.clear();controls.enabled=true;camera.near=2;camera.updateProjectionMatrix();camera.position.copy(saved.position);controls.target.copy(saved.target);document.body.classList.remove('walking');},update(dt){if(!active)return;
    let f=Number(keys.has('KeyW')||keys.has('ArrowUp'))-Number(keys.has('KeyS')||keys.has('ArrowDown'));
    let r=Number(keys.has('KeyD')||keys.has('ArrowRight'))-Number(keys.has('KeyA')||keys.has('ArrowLeft'));
    const norm=Math.hypot(f,r)||1,speed=(keys.has('ShiftLeft')||keys.has('ShiftRight')?5.5:2.4)*dt;
    const dx=(Math.sin(yaw)*f-Math.cos(yaw)*r)/norm*speed,dz=(Math.cos(yaw)*f+Math.sin(yaw)*r)/norm*speed;
    const valid=(x,z)=>!blocked(x,z)&&Math.abs(ground(x,z)-position.y)<1.5&&inBounds(x,z);
    if(valid(position.x+dx,position.z))position.x+=dx;if(valid(position.x,position.z+dz))position.z+=dz;
    position.y=ground(position.x,position.z);avatar.position.copy(position);if(f||r)avatar.rotation.y=Math.atan2(dx,dz);gait+=dt*(speed/dt||0)*3.2;avatar.userData.gait(gait,!!(f||r));
    const reach=street?5:7;const target=position.clone().add(new THREE.Vector3(0,1.35,0));let distance=reach;
    for(let d=1;d<reach;d+=.35){if(blocked(position.x-Math.sin(yaw)*d,position.z-Math.cos(yaw)*d)){distance=Math.max(.7,d-.4);break;}}
    const desired=new THREE.Vector3(position.x-Math.sin(yaw)*distance,position.y+(street?1.6:2)+pitch*distance,position.z-Math.cos(yaw)*distance);
    desired.y=Math.max(desired.y,yFn(desired.x,desired.z)+1);camera.position.lerp(desired,1-Math.exp(-dt*12));if(street&&pitch<0)camera.lookAt(target.x,target.y-pitch*8,target.z);else camera.lookAt(target);controls.target.copy(target);
  }};return api;
}

/** Uniform grid keeps street-level collision queries local, even with 80k buildings. */
export function buildingIndex(buildings){
 const grid=new Map(),size=80,key=(x,z)=>(x+4096)*8192+(z+4096);
 for(const b of buildings){if(!b.f?.length)continue;const xs=b.f.map(p=>p[0]),zs=b.f.map(p=>p[1]);
  const bounds={f:b.f,minX:Math.min(...xs),maxX:Math.max(...xs),minZ:Math.min(...zs),maxZ:Math.max(...zs)};
  for(let x=Math.floor(bounds.minX/size);x<=Math.floor(bounds.maxX/size);x++)for(let z=Math.floor(bounds.minZ/size);z<=Math.floor(bounds.maxZ/size);z++){const k=key(x,z);if(!grid.has(k))grid.set(k,[]);grid.get(k).push(bounds);}
 }
 return (x,z)=>{const list=grid.get(key(Math.floor(x/size),Math.floor(z/size)));if(!list)return false;for(const b of list)if(x>=b.minX&&x<=b.maxX&&z>=b.minZ&&z<=b.maxZ&&pointInPoly(x,z,b.f))return true;return false;};
}
