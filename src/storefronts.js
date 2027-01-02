import * as THREE from 'three';
import {nearestSegment} from './motion.js';
import {pointInPoly} from './geo.js';
export function createStorefronts(data,buildings,yFn,scene,onVisit){
 const root=new THREE.Group();scene.add(root);const signs=[];const destinations=[];
 const box=new THREE.BoxGeometry(1,1,1),colors=[0xb53229,0x278777,0x266b3f,0x315d9c,0x167381,0xc64830,0x75422a,0xc43636,0xa77032];
 const list=document.getElementById('business-list');
 data.places.forEach((place,i)=>{
  const containing=buildings.find(b=>pointInPoly(...place.p,b.f));
  let edges=[];for(const b of containing?[containing]:buildings){for(let j=1;j<b.f.length;j++)edges.push({a:b.f[j-1],b:b.f[j]});}
  const edge=nearestSegment(...place.p,edges);if(!edge||edge.distance>100)return;
  const dx=edge.b[0]-edge.a[0],dz=edge.b[1]-edge.a[1],len=Math.hypot(dx,dz);
  let nx=-dz/len,nz=dx/len;
  if(containing&&pointInPoly(edge.x+nx,edge.z+nz,containing.f)){nx=-nx;nz=-nz;}
  const g=new THREE.Group();g.position.set(edge.x+nx*.1,yFn(edge.x,edge.z)+.15,edge.z+nz*.1);g.rotation.y=Math.atan2(nx,nz);root.add(g);
  const width=Math.max(4,Math.min(13,len-1));
  function part(color,x,y,z,w,h,d,emissive=false){const mat=new THREE.MeshStandardMaterial({color,roughness:.65,emissive:emissive?color:0,emissiveIntensity:.1});const m=new THREE.Mesh(box,mat);m.position.set(x,y,z);m.scale.set(w,h,d);g.add(m);return m;}
  // The facade shader draws the glazing; this adds the named sign and a sloped awning.
  const awning=part(colors[i%colors.length],0,3.05,.75,width,.08,1.6);awning.rotation.x=.3;
  part(colors[i%colors.length],0,2.68,1.5,width,.3,.05);
  part(0x14211e,0,3.95,.08,width+.1,1.0,.2);
  const canvas=document.createElement('canvas');canvas.width=1024;canvas.height=128;const ctx=canvas.getContext('2d');ctx.fillStyle='#14211e';ctx.fillRect(0,0,1024,128);ctx.fillStyle='#fff0c8';ctx.textAlign='center';ctx.textBaseline='middle';ctx.font=`bold ${place.name.length>25?39:49}px Georgia`;ctx.fillText(place.name.toUpperCase(),512,65,980);
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
  const sign=new THREE.Mesh(new THREE.PlaneGeometry(width,.9),new THREE.MeshStandardMaterial({map:texture,emissiveMap:texture,emissive:0xffffff,emissiveIntensity:.2,side:THREE.DoubleSide}));sign.position.set(0,3.95,.2);g.add(sign);signs.push(sign);
  // Pavement furniture: produce crates, planters and café tables.
  for(let j=0;j<3;j++){const x=(j-1)*width*.28;part(0x6e4c2c,x,.4,.7,1.1,.8,.6);part(j%2?0xc98a2c:0x4c7a3e,x,.86,.7,1,.14,.5);}
  const visit=[g.position.x+nx*5,g.position.z+nz*5];destinations.push({...place,visit});
  const b=document.createElement('button');b.textContent=place.name;b.addEventListener('click',()=>onVisit(visit));list.append(b);
 });
 return {root,destinations,update(night){for(const sign of signs)sign.material.emissiveIntensity=.15+night*1.3;}};
}
