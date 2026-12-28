// Static collision uses the same baked world triangles as the visible structure, with no filled-in underpasses.
export function geometryCollisionCells(geometries, size = 150) {
  const cells = new Map();
  for (const geometry of geometries) {
    const p = geometry.attributes.position, index = geometry.index;
    for (let i = 0; i < (index?.count ?? p.count); i += 3) {
      const ids = [0,1,2].map(k => index ? index.getX(i+k) : i+k);
      const points = ids.map(id => [p.getX(id),p.getY(id),p.getZ(id)]);
      const cx = points.reduce((n,v)=>n+v[0],0)/3, cz = points.reduce((n,v)=>n+v[2],0)/3, key = Math.floor(cx/size)+','+Math.floor(cz/size);
      if (!cells.has(key)) cells.set(key,{vertices:[],indices:[],lookup:new Map(),minX:Infinity,maxX:-Infinity,minZ:Infinity,maxZ:-Infinity});
      const cell=cells.get(key);
      for(const v of points){
        const k=v.join(',');let id=cell.lookup.get(k);
        if(id===undefined){id=cell.vertices.length/3;cell.lookup.set(k,id);cell.vertices.push(...v);}
        cell.indices.push(id);cell.minX=Math.min(cell.minX,v[0]);cell.maxX=Math.max(cell.maxX,v[0]);cell.minZ=Math.min(cell.minZ,v[2]);cell.maxZ=Math.max(cell.maxZ,v[2]);
      }
    }
  }
  return [...cells.values()].map(c=>({vertices:new Float32Array(c.vertices),indices:new Uint32Array(c.indices),parapets:[],minX:c.minX,maxX:c.maxX,minZ:c.minZ,maxZ:c.maxZ}));
}
