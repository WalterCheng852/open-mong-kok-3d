// T.S. 115 at mapped one-way exits. Placement is inferred from topology, not surveyed sign poles.
import * as THREE from 'three/webgpu';
import { texture } from 'three/tsl';
import { isSceneryRoad, night } from './world.js';
import { findRoadEnds } from './roadends.js';

export const NO_ENTRY_DIAMETER = .75; // TPDM V3 (Aug 2026), 2.3.2.43, T.S. 115 (T.C. 112).
const ground = r => r.k !== 'pedestrian' && !r.deck && !isSceneryRoad(r);
const key = p => p.join(',');
function distance(p,a,b) {
  const dx=b[0]-a[0],dz=b[1]-a[1],t=Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dz)/(dx*dx+dz*dz||1)));
  return Math.hypot(p[0]-a[0]-dx*t,p[1]-a[1]-dz*t);
}
const OUT=4; // furthest a pole moves outwards to reach the pavement (game value)
// `clear` is the fixture test of the street (buildings, bridges); the surveyed carriageway is asked for as well, because
// the mapped road widths are only estimates and left poles standing in the middle of real junctions.
export function layoutNoEntry(data,clear=()=>true) {
  const inRoad=data.pavement?.inRoad||(()=>false);
  const dry=(x,z)=>!inRoad(x,z)&&!inRoad(x+.3,z)&&!inRoad(x-.3,z)&&!inRoad(x,z+.3)&&!inRoad(x,z-.3)&&clear(x,z);
  const nodes=new Map(),cells=new Map(),signs=[],seen=new Set(),deferred=[];
  const ends=findRoadEnds(data);
  data.roads.forEach((r,id)=>{
    if(!ground(r))return;
    r.p.forEach((p,i)=>{
      const legs=nodes.get(key(p))||[];legs.push({id,i,degree:i>0&&i<r.p.length-1?2:1});nodes.set(key(p),legs);
      if(i){
        const a=r.p[i-1],o={a,b:p,r:r.w/2};
        for(let x=Math.floor((Math.min(a[0],p[0])-o.r-.2)/50);x<=Math.floor((Math.max(a[0],p[0])+o.r+.2)/50);x++)
          for(let z=Math.floor((Math.min(a[1],p[1])-o.r-.2)/50);z<=Math.floor((Math.max(a[1],p[1])+o.r+.2)/50);z++){
            const k=x+','+z;(cells.get(k)||cells.set(k,[]).get(k)).push(o);
          }
      }
    });
  });
  data.roads.forEach((r,id)=>{
    if(!ground(r)||!r.o||r.p.length<2)return;
    // The importer reverses oneway=-1, so p.at(-1) is always the legal exit.
    const p=r.p.at(-1),q=r.p.at(-2),legs=nodes.get(key(p))||[];
    if(legs.reduce((n,l)=>n+l.degree,0)<3)return;
    if(ends.some(e=>e.road===r&&Math.hypot(e.x-p[0],e.z-p[1])<.01))return;
    const length=Math.hypot(p[0]-q[0],p[1]-q[1]);if(length<1)return;
    const dx=(p[0]-q[0])/length,dz=(p[1]-q[1])/length,yaw=Math.atan2(dx,dz);
    const signature=key(p)+':'+yaw.toFixed(4);if(seen.has(signature))return;
    // The half-width + .5 m lateral placement is the task's game value. Set back as a pair
    // only enough to clear the crossing road, never place a pole in another carriageway.
    // Each side takes its nearest pavement; with none within reach that side gets no pole.
    const pair=[];
    for(const side of [-1,1])place:for(let back=0;back<=Math.min(length-1,30);back+=.5)for(let out=0;out<=OUT;out+=.5){
      const off=r.w/2+.5+out,s={roadId:id,exit:[...p],side,setback:back,outward:out,x:p[0]-dx*back+side*dz*off,z:p[1]-dz*back-side*dx*off,yaw};
      if(!(cells.get(Math.floor(s.x/50)+','+Math.floor(s.z/50))||[]).every(o=>distance([s.x,s.z],o.a,o.b)>o.r+.1))continue;
      if(dry(s.x,s.z)){pair.push(s);break place;}
    }
    if(!pair.length){deferred.push(id);return;}
    seen.add(signature);signs.push(...pair);
  });
  return {signs,deferred};
}
export function createNoEntry(data,clear) {
  const layout=layoutNoEntry(data,clear),group=new THREE.Group();group.name='one-way-no-entry';
  const canvas=document.createElement('canvas');canvas.width=256;canvas.height=128;
  const c=canvas.getContext('2d');
  // Front and grey reverse share one atlas. Symbol proportions follow the T.S.115 illustration;
  // the .75 m diameter is normative; pole sizes and mounting centre 2.5 m are game values.
  c.fillStyle='#ed171d';c.beginPath();c.arc(64,64,63,0,Math.PI*2);c.fill();
  c.fillStyle='#fff';c.beginPath();c.roundRect(9,52,110,24,5);c.fill();
  c.fillStyle='#787d7c';c.beginPath();c.arc(192,64,63,0,Math.PI*2);c.fill();
  const map=new THREE.CanvasTexture(canvas);map.colorSpace=THREE.SRGBColorSpace;
  const face=new THREE.MeshStandardNodeMaterial({map,transparent:true,alphaTest:.5,roughness:.65,emissiveMap:map,emissive:0xffffff});
  face.emissiveNode=texture(map).rgb.mul(night).mul(.6);
  const g=new THREE.PlaneGeometry(NO_ENTRY_DIAMETER,NO_ENTRY_DIAMETER),u=g.attributes.uv;
  for(let i=0;i<u.count;i++)u.setX(i,u.getX(i)*.5);
  const back=g.clone().rotateY(Math.PI),v=back.attributes.uv;
  for(let i=0;i<v.count;i++)v.setX(i,v.getX(i)+.5);
  const faces=new THREE.InstancedMesh(g,face,layout.signs.length),backs=new THREE.InstancedMesh(back,new THREE.MeshStandardNodeMaterial({map,transparent:true,alphaTest:.5,roughness:.8}),layout.signs.length);
  const posts=new THREE.InstancedMesh(new THREE.CylinderGeometry(.035,.035,2.5,6),new THREE.MeshStandardNodeMaterial({color:0x777d7d,roughness:.65}),layout.signs.length),m=new THREE.Matrix4();
  layout.signs.forEach((s,i)=>{
    m.makeTranslation(s.x,1.25,s.z);posts.setMatrixAt(i,m);
    m.makeRotationY(s.yaw);m.setPosition(s.x,2.5,s.z);faces.setMatrixAt(i,m);
    m.setPosition(s.x-Math.sin(s.yaw)*.01,2.5,s.z-Math.cos(s.yaw)*.01);backs.setMatrixAt(i,m);
  });
  group.add(posts,faces,backs);group.userData.layout=layout;
  return {group,layout};
}
