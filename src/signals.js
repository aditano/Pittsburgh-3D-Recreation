import * as THREE from 'three';
/** Two opposing phases, each followed by yellow and an all-red clearance. */
export function signalPhase(time,axis,offset=0){
 const t=((time+offset)%70+70)%70;
 const local=(t-axis*35+70)%70;
 return local<28?'green':local<32?'yellow':'red';
}
/** Smallest angle between two headings, in [0, π]. */
export function headingDelta(a,b){
 let d=Math.abs(a-b)%(Math.PI*2);
 if(d>Math.PI)d=Math.PI*2-d;
 return d;
}
/** Map an approach heading onto a junction's two-phase corridor. */
export function corridorAxis(heading,reference){
 const d=headingDelta(heading,reference);
 return d<=Math.PI/4||d>=(3*Math.PI)/4?0:1;
}
/** Assign signalAxis on every approach so perpendicular corridors alternate. */
export function assignSignalAxes(approaches){
 if(!approaches.length)return;
 const headings=approaches.map((s)=>Math.atan2(s.b[0]-s.a[0],s.b[1]-s.a[1]));
 let ref=0;
 for(let i=1;i<headings.length;i++)if(Math.abs(headings[i])<Math.abs(headings[ref]))ref=i;
 const reference=headings[ref];
 for(let i=0;i<approaches.length;i++)approaches[i].signalAxis=corridorAxis(headings[i],reference);
}
export function createSignals(mapped,segments,yFn,scene,street=null){
 const junctions=[];
 // Multiple OSM heads at an intersection share a controller.
 for(const node of mapped||[]){if(!junctions.some(j=>Math.hypot(j.x-node.p[0],j.z-node.p[1])<32))junctions.push({x:node.p[0],z:node.p[1],offset:(node.id%17)*3,approaches:[]});}
 for(const s of segments){let best=null,distance=28;for(const j of junctions){const d=Math.hypot(s.b[0]-j.x,s.b[1]-j.z);if(d<distance){best=j;distance=d;}}
  if(best&&!(street&&s.fast)){s.signal=best;best.approaches.push(s);}
 }
 for(const s of segments)if(s.signal?.approaches.length<2)delete s.signal;
 const active=junctions.filter(j=>j.approaches.length>1);
 for(const j of active)assignSignalAxes(j.approaches);
 const root=new THREE.Group();root.name='traffic-signals';scene.add(root);
 const heads=[];
 for(const j of active){const directions=new Set();
  // Prefer the approach that actually ends at the junction.
  const order=street?[...j.approaches].sort((p,q)=>Math.hypot(p.b[0]-j.x,p.b[1]-j.z)-Math.hypot(q.b[0]-j.x,q.b[1]-j.z)):j.approaches;
  for(const s of order){const dx=(s.b[0]-s.a[0])/s.length,dz=(s.b[1]-s.a[1])/s.length,key=(Math.round(Math.atan2(dx,dz)/(.5*Math.PI))+4)%4;if(directions.has(key))continue;
   if(street){
    // Mast arm on the far right corner, reaching back over the lanes.
    if(s.fast)continue;
    let spot=null;
    for(let f=6;f<=22&&!spot;f+=1.5){const side=(s.half??4)+.8,x=s.b[0]+dx*f-dz*side,z=s.b[1]+dz*f+dx*side;
     const e=street.edgeDistance(x,z);if(e>.5&&e<3&&!street.blocked(x,z))spot=[x,z];}
    if(!spot)continue;
    directions.add(key);heads.push({j,axis:s.signalAxis,x:spot[0],z:spot[1],heading:Math.atan2(dx,dz)+Math.PI,reach:Math.min(7,(s.half??4)*.8+.8)});
    continue;}
   directions.add(key);heads.push({j,axis:s.signalAxis,x:s.b[0]-dx*8+dz*4.5,z:s.b[1]-dz*8-dx*4.5,heading:Math.atan2(dx,dz)+Math.PI,reach:0});}}
 const box=new THREE.BoxGeometry(1,1,1),dummy=new THREE.Object3D();
 const poles=new THREE.InstancedMesh(box,new THREE.MeshStandardMaterial({color:0x2c2e2e,metalness:.4,roughness:.6}),heads.length*2);
 const housings=new THREE.InstancedMesh(box,new THREE.MeshStandardMaterial({color:0xc9a227,roughness:.55}),heads.length);
 const lamps=new THREE.InstancedMesh(street?new THREE.OctahedronGeometry(.15,0):new THREE.SphereGeometry(.13,8,6),new THREE.MeshBasicMaterial({color:0xffffff}),heads.length*3);
 lamps.instanceMatrix.setUsage(THREE.StaticDrawUsage);
 function set(mesh,i,x,y,z,heading,w,h,d){dummy.position.set(x,y,z);dummy.rotation.set(0,heading,0);dummy.scale.set(w,h,d);dummy.updateMatrix();mesh.setMatrixAt(i,dummy.matrix);}
 heads.forEach((h,i)=>{const y=yFn(h.x,h.z),fx=Math.sin(h.heading),fz=Math.cos(h.heading);
  // Local +X of the head points back toward the road centre.
  const ax=fz,az=-fx,hx=h.x+ax*h.reach,hz=h.z+az*h.reach;
  set(poles,i*2,h.x,y+3.3,h.z,0,.22,6.8,.22);
  set(poles,i*2+1,h.x+ax*h.reach/2,y+6.5,h.z+az*h.reach/2,h.heading,h.reach+.2,.14,.14);
  set(housings,i,hx,y+5.9,hz,h.heading,.4,1.15,.3);
  for(let k=0;k<3;k++)set(lamps,i*3+k,hx+fx*.16,y+6.27-k*.37,hz+fz*.16,h.heading,1,1,.5);
 });root.add(poles,housings,lamps);
 const bright={red:new THREE.Color(3,.25,.15),yellow:new THREE.Color(3,1.6,.15),green:new THREE.Color(.3,2.6,1.4)},dark=new THREE.Color(0x151b1d);
 let last=-1;
 return {root,count:active.length,canPass(s,time,distance){if(!s.signal)return true;const phase=signalPhase(time,s.signalAxis,s.signal.offset);return phase==='green'||(phase==='yellow'&&distance<6);},update(time){
  const tick=Math.floor(time);if(tick===last)return;last=tick;
  heads.forEach((h,i)=>{const phase=signalPhase(time,h.axis,h.j.offset);['red','yellow','green'].forEach((color,k)=>lamps.setColorAt(i*3+k,phase===color?bright[color]:dark));});if(lamps.instanceColor)lamps.instanceColor.needsUpdate=true;}};
}
