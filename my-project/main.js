import * as THREE from 'three';
import GUI from 'lil-gui';

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
document.body.appendChild(renderer.domElement);

const scene  = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, window.innerWidth/window.innerHeight, 0.1, 500);
camera.position.set(0, 12, 20);

const keys = {};
window.addEventListener('keydown', e => keys[e.code] = true);
window.addEventListener('keyup',   e => keys[e.code] = false);

// ─── terrain helpers ──────────────────────────────────────────────────────────
function h2(x,y){const n=Math.sin(x*127.1+y*311.7)*43758.5453;return n-Math.floor(n);}
function sn(x,y){const ix=Math.floor(x),iy=Math.floor(y),fx=x-ix,fy=y-iy,ux=fx*fx*(3-2*fx),uy=fy*fy*(3-2*fy);return h2(ix,iy)*(1-ux)*(1-uy)+h2(ix+1,iy)*ux*(1-uy)+h2(ix,iy+1)*(1-ux)*uy+h2(ix+1,iy+1)*ux*uy;}
function fbm(x,y,o=5){let v=0,a=0.5;for(let i=0;i<o;i++){v+=a*sn(x,y);x*=2;y*=2;a*=0.5;}return v;}
function getH(x,z){return Math.max(0,1-(x*x+z*z)/1600)*fbm(x*.08,z*.08,6)*10;}
const rng = (a,b) => a + Math.random()*(b-a);

// ─── shared vertex shader (NO wind) ──────────────────────────────────────────
const VERT = `
  varying vec3 vW;
  varying vec3 vN;
  varying vec3 vVP;
  void main(){
    vec4 wp = modelMatrix * vec4(position,1.);
    vW  = wp.xyz;
    vN  = normalize(normalMatrix * normal);
    vVP = (modelViewMatrix * vec4(position,1.)).xyz;
    gl_Position = projectionMatrix * vec4(vVP,1.);
  }
`;

// ─── B&W toon shader ──────────────────────────────────────────────────────────
const FRAG = `
precision highp float;
uniform float uBands;
uniform float uHatch;
uniform float uHatchAngle;
uniform float uRim;
uniform float uInk;
varying vec3 vW;
varying vec3 vN;
varying vec3 vVP;
float hash(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
float vnoise(vec2 p){
  vec2 i=floor(p),f=fract(p),u=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),u.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),u.x),u.y);
}
float tri(float scl){
  vec3 aN=abs(vN),bl=pow(aN,vec3(6.));bl/=bl.x+bl.y+bl.z+.001;
  return vnoise(vW.yz*scl)*bl.x+vnoise(vW.xz*scl)*bl.y+vnoise(vW.xy*scl)*bl.z;
}
float hatchLine(vec2 uv,float freq,float wobble){
  float w=vnoise(uv*vec2(0.05,6.0))*wobble;
  float band=fract((uv.x+w)*freq);
  return 1.0-smoothstep(0.0,0.18,band)*smoothstep(1.0,0.82,band);
}
void main(){
  vec3 L=normalize(vec3(.6,1.,.4));
  vec3 N=normalize(vN);
  vec3 V=normalize(-vVP);
  vec3 LV=normalize((viewMatrix*vec4(L,0.)).xyz);
  float ndl=dot(N,LV)*.5+.5;
  float bands=max(2.0,uBands);
  float toon=floor(ndl*bands)/bands;
  float rim=pow(1.0-max(dot(N,V),0.0),4.0)*uRim;
  float grey=clamp(toon+rim,0.,1.);
  float ca=cos(uHatchAngle),sa=sin(uHatchAngle);
  vec3 aN=abs(vN),bl=pow(aN,vec3(6.));bl/=bl.x+bl.y+bl.z+.001;
  vec2 uvXZ=vec2(ca*vW.x-sa*vW.z,sa*vW.x+ca*vW.z);
  vec2 uvXY=vec2(ca*vW.x-sa*vW.y,sa*vW.x+ca*vW.y);
  vec2 uvYZ=vec2(ca*vW.y-sa*vW.z,sa*vW.y+ca*vW.z);
  vec2 uv=uvXZ*bl.y+uvXY*bl.z+uvYZ*bl.x;
  float freq=5.0+tri(2.0)*2.0;
  float h1=hatchLine(uv,freq,0.3);
  float h2=hatchLine(vec2(-uv.y,uv.x),freq*.9,0.25)*.55;
  float shadowDepth=1.0-smoothstep(0.0,0.55,grey);
  float crossDepth=1.0-smoothstep(0.0,0.28,grey);
  float hatchMask=clamp(h1*shadowDepth*uHatch+h2*crossDepth*uHatch,0.,1.);
  float final=grey;
  final=mix(final,uInk*0.05,hatchMask);
  float edge=abs(fract(ndl*bands)-.5);
  float jitter=tri(20.0)*0.04;
  if(edge<jitter) final=mix(final,final*.7,.4);
  gl_FragColor=vec4(vec3(clamp(final,0.,1.)),1.0);
}
`;

// ─── PAINTABLE TREE SHADER — watercolor pastel ────────────────────────────────
// uFillProgress: 0=unpainted, 0→1 = ink bleeding up from base, 1=fully painted
// The bleed front is a noisy horizontal threshold that rises with fillProgress.
// Above the front: watercolor wash. Below: still B&W.
const PAINT_FRAG = `
precision highp float;
uniform float uBands;
uniform float uHatch;
uniform float uHatchAngle;
uniform float uRim;
uniform float uInk;
uniform vec3  uPaintColor;
uniform float uFillProgress; // 0=none, 1=fully painted
uniform float uGlow;
uniform float uInRange;
uniform float uTime;
varying vec3 vW;
varying vec3 vN;
varying vec3 vVP;

float hash(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
float vnoise(vec2 p){
  vec2 i=floor(p),f=fract(p),u=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),u.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),u.x),u.y);
}
float fbm2(vec2 p){
  return vnoise(p)*.55 + vnoise(p*2.1+vec2(3.7,1.2))*.28 + vnoise(p*4.3+vec2(1.1,5.5))*.17;
}
float tri(float scl){
  vec3 aN=abs(vN),bl=pow(aN,vec3(6.));bl/=bl.x+bl.y+bl.z+.001;
  return vnoise(vW.yz*scl)*bl.x+vnoise(vW.xz*scl)*bl.y+vnoise(vW.xy*scl)*bl.z;
}
float hatchLine(vec2 uv,float freq,float wobble){
  float w=vnoise(uv*vec2(0.05,6.0))*wobble;
  float band=fract((uv.x+w)*freq);
  return 1.0-smoothstep(0.0,0.18,band)*smoothstep(1.0,0.82,band);
}

void main(){
  vec3 L=normalize(vec3(.6,1.,.4));
  vec3 N=normalize(vN);
  vec3 V=normalize(-vVP);
  vec3 LV=normalize((viewMatrix*vec4(L,0.)).xyz);
  float ndl=dot(N,LV)*.5+.5;
  float bands=max(2.0,uBands);
  float toon=floor(ndl*bands)/bands;
  float rim=pow(1.0-max(dot(N,V),0.0),4.0)*uRim;
  float grey=clamp(toon+rim,0.,1.);

  float ca=cos(uHatchAngle),sa=sin(uHatchAngle);
  vec3 aN=abs(vN),bl=pow(aN,vec3(6.));bl/=bl.x+bl.y+bl.z+.001;
  vec2 uvXZ=vec2(ca*vW.x-sa*vW.z,sa*vW.x+ca*vW.z);
  vec2 uvXY=vec2(ca*vW.x-sa*vW.y,sa*vW.x+ca*vW.y);
  vec2 uvYZ=vec2(ca*vW.y-sa*vW.z,sa*vW.y+ca*vW.z);
  vec2 uv=uvXZ*bl.y+uvXY*bl.z+uvYZ*bl.x;
  float freq=5.0+tri(2.0)*2.0;
  float h1=hatchLine(uv,freq,0.3);
  float h2=hatchLine(vec2(-uv.y,uv.x),freq*.9,0.25)*.55;
  float shadowDepth=1.0-smoothstep(0.0,0.55,grey);
  float crossDepth=1.0-smoothstep(0.0,0.28,grey);
  float hatchMask=clamp(h1*shadowDepth*uHatch+h2*crossDepth*uHatch,0.,1.);
  float bwVal=grey;
  bwVal=mix(bwVal,uInk*0.05,hatchMask);
  float edgeV=abs(fract(ndl*bands)-.5);
  float jitter=tri(20.0)*0.04;
  if(edgeV<jitter) bwVal=mix(bwVal,bwVal*.7,.4);
  vec3 bw = vec3(clamp(bwVal,0.,1.));

  // ── Watercolor wash ──────────────────────────────────────────────────────────
  // Paper color (warm off-white)
  vec3 paper = vec3(0.97, 0.95, 0.91);

  // Soft pastel: mix the paint color toward white heavily (pastel = color + lots of white)
  vec3 pastel = mix(uPaintColor, paper, 0.38);

  // Lit areas: lighter, more paper showing through (watercolor is transparent)
  // Shadow areas: slightly deeper version of the color
  vec3 litColor  = mix(pastel,  paper, 0.22);        // lit = pale wash
  vec3 shadColor = mix(pastel * 0.78, paper, 0.08);  // shadow = slightly deeper

  // Toon-band the color just like the B&W
  float colorBand = floor(ndl * 3.0) / 3.0;
  vec3 watercolor = mix(shadColor, litColor, colorBand);

  // Granulation: real watercolor has darker pigment pooling in dips
  // Simulate with noise that darkens slightly in shadow
  float gran = fbm2(vW.xz * 1.8 + vW.y * 0.5) * 0.12;
  watercolor -= vec3(gran) * (1.0 - colorBand);

  // Soft ink hatching still shows through at reduced opacity (like pencil under wash)
  watercolor = mix(watercolor, watercolor * 0.72, hatchMask * 0.45);

  // Rim in watercolor mode: soft luminous edge of paint color
  float rimWC = pow(1.0-max(dot(N,V),0.0),3.0)*uRim*0.5;
  watercolor += pastel * rimWC * 0.4;

  // ── Ink bleed front ──────────────────────────────────────────────────────────
  // The fill rises from the bottom (vW.y = world height at base of tree)
  // We don't know exact tree base, but we can use a normalized height relative to fill progress.
  // Map vW.y so the front sweeps from ~0 to ~10 (max tree height)
  float treeHeight = 14.0; // generous — covers tallest scaled tree
  float normY = vW.y / treeHeight; // 0 at base, 1 at tip

  // Noisy bleed edge — horizontal fbm makes the front look like spreading ink
  float bleedNoise = fbm2(vW.xz * 0.6) * 0.12; // reduced noise — cleaner top fill
  float bleedEdge  = normY - bleedNoise; // noisy front
  // How far this pixel is below the fill front
  float fillAmt = smoothstep(0.0, 0.12, uFillProgress - bleedEdge);

  // ── Glow (unpainted) ─────────────────────────────────────────────────────────
  float glowPulse = uGlow * (0.7 + 0.3*sin(uTime*3.0));
  float glowStr   = mix(glowPulse*0.5, glowPulse*1.4, uInRange);
  float silhouette= pow(1.0-max(dot(N,V),0.0),2.0);
  vec3  glowColor = mix(vec3(0.9,0.95,1.0), vec3(1.0,0.92,0.5), uInRange);
  vec3  glowEmit  = glowColor * silhouette * glowStr * 2.0 + glowColor * 0.15 * glowStr;

  // ── Composite ────────────────────────────────────────────────────────────────
  vec3 col = mix(bw + glowEmit, watercolor, fillAmt);

  gl_FragColor = vec4(clamp(col,0.,1.),1.0);
}
`;

// ─── material system ──────────────────────────────────────────────────────────
const guiP = { bands:3.0, hatch:0.85, hatchAngle:35.0, rim:0.6, ink:0.92 };
const allMats = [];
const timeUniform = { value: 0 };

// ─── END-GAME COLOR CYCLE ─────────────────────────────────────────────────────
// When all 7 trees are painted, background trees slowly cycle through pastel hues.
// Each background tree gets its own paintMat so we can drive uFillProgress and uPaintColor.
const bgTreeMats   = [];  // populated during scatter
let   endgameActive = false;
let   cycleTimer    = 0;
const CYCLE_DURATION = 30; // seconds per full color rotation (very slow)

// Pastel hues to cycle through (HSL-ish progression, no green)
const CYCLE_COLORS = [
  new THREE.Color('#f2a7b8'), // blush
  new THREE.Color('#f7c89b'), // peach
  new THREE.Color('#c9a8e2'), // lavender
  new THREE.Color('#aab8e8'), // periwinkle
  new THREE.Color('#90d4e8'), // sky
  new THREE.Color('#f0e090'), // butter
  new THREE.Color('#e8a0c0'), // rose
  new THREE.Color('#f2a7b8'), // back to blush (loop)
];

// Each bg tree gets its own offset into the color cycle so they're all different
const bgTreeOffsets = [];

function triggerEndgame() {
  endgameActive = true;
  cycleTimer    = 0;
  bgTreeMats.forEach((mat, i) => {
    // Random starting offset so each tree is at a different point in the palette
    bgTreeOffsets[i] = Math.random();
    const delay = i * 0.15;
    setTimeout(() => {
      mat.uniforms.uFillProgress.value = 0.0;
      // Set initial color from palette based on offset
      const ci = Math.floor(bgTreeOffsets[i] * CYCLE_COLORS.length) % CYCLE_COLORS.length;
      mat.uniforms.uPaintColor.value.copy(CYCLE_COLORS[ci]);
      const startT = performance.now();
      function fill() {
        const t = (performance.now() - startT) / 800;
        mat.uniforms.uFillProgress.value = Math.min(t * 1.6, 1.6);
        if(t < 1.0) requestAnimationFrame(fill);
      }
      fill();
    }, delay * 1000);
  });
}

function updateEndgame(dt) {
  if(!endgameActive) return;
  cycleTimer += dt;

  bgTreeMats.forEach((mat, i) => {
    // Each tree has its own offset so they cycle at different phases — all different colors
    const t      = ((cycleTimer / CYCLE_DURATION) + bgTreeOffsets[i]) % 1.0;
    const nSegs  = CYCLE_COLORS.length - 1;
    const raw    = t * nSegs;
    const i0     = Math.floor(raw);
    const i1     = Math.min(i0 + 1, nSegs);
    const smooth = (raw - i0) ** 2 * (3 - 2 * (raw - i0));
    const col    = CYCLE_COLORS[i0].clone().lerp(CYCLE_COLORS[i1], smooth);
    mat.uniforms.uPaintColor.value.copy(col);
  });
}



function toonMat(opts={}) {
  const m = new THREE.ShaderMaterial({
    uniforms:{
      uBands:      {value: opts.bands      ?? guiP.bands},
      uHatch:      {value: opts.hatch      ?? guiP.hatch},
      uHatchAngle: {value:(opts.hatchAngle ?? guiP.hatchAngle)*Math.PI/180},
      uRim:        {value: opts.rim        ?? guiP.rim},
      uInk:        {value: opts.ink        ?? guiP.ink},
    },
    vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide,
  });
  allMats.push(m);
  return m;
}

// Returns a paint-capable material with its own uniforms object
function paintMat(opts={}) {
  const u = {
    uBands:        {value: opts.bands      ?? guiP.bands},
    uHatch:        {value: opts.hatch      ?? guiP.hatch},
    uHatchAngle:   {value:(opts.hatchAngle ?? guiP.hatchAngle)*Math.PI/180},
    uRim:          {value: opts.rim        ?? guiP.rim},
    uInk:          {value: opts.ink        ?? guiP.ink},
    uPaintColor:   {value: new THREE.Color(1,1,1)},
    uFillProgress: {value: 0.0},
    uGlow:         {value: 1.0},
    uInRange:      {value: 0.0},
    uTime:         timeUniform,
  };
  const m = new THREE.ShaderMaterial({
    uniforms: u, vertexShader: VERT, fragmentShader: PAINT_FRAG, side: THREE.DoubleSide,
  });
  allMats.push(m);
  return m;
}

function syncMats() {
  allMats.forEach(m=>{
    m.uniforms.uBands.value      = guiP.bands;
    m.uniforms.uHatch.value      = guiP.hatch;
    m.uniforms.uHatchAngle.value = guiP.hatchAngle*Math.PI/180;
    m.uniforms.uRim.value        = guiP.rim;
    m.uniforms.uInk.value        = guiP.ink;
  });
}

// ─── scene ────────────────────────────────────────────────────────────────────
scene.background = new THREE.Color(0xf4f0eb);
scene.fog = new THREE.FogExp2(0xf4f0eb, 0.016);

// ─── terrain ──────────────────────────────────────────────────────────────────
const tGeo = new THREE.PlaneGeometry(80,80,90,90);
tGeo.rotateX(-Math.PI/2);
const tP = tGeo.attributes.position;
for(let i=0;i<tP.count;i++) tP.setY(i,getH(tP.getX(i),tP.getZ(i)));
tGeo.computeVertexNormals();
const terrainMesh = new THREE.Mesh(tGeo, toonMat());
terrainMesh.receiveShadow = true;
scene.add(terrainMesh);

const wMesh = new THREE.Mesh(new THREE.PlaneGeometry(120,120,1,1), toonMat({hatch:0.2,rim:0.1}));
wMesh.rotation.x=-Math.PI/2; wMesh.position.y=0.25; scene.add(wMesh);

// ─── geometry helpers ─────────────────────────────────────────────────────────
function jitter(geo, amt){
  const p=geo.attributes.position;
  for(let i=0;i<p.count;i++){p.setX(i,p.getX(i)+rng(-amt,amt));p.setY(i,p.getY(i)+rng(-amt,amt));p.setZ(i,p.getZ(i)+rng(-amt,amt));}
  geo.computeVertexNormals(); return geo;
}
function add(g,geo,pos,ry=0,mat=null){
  const m=new THREE.Mesh(geo,mat||toonMat());
  m.position.set(...pos);m.rotation.y=ry;m.castShadow=m.receiveShadow=true;g.add(m);return m;
}

// ─── PAINTABLE TREES ─────────────────────────────────────────────────────────
// These are 7 special trees. Each tree group gets one shared paintMat
// so the whole tree changes color at once.

const PAINT_COLORS = [
  { name:'Blush',      hex:'#f2a7b8' },
  { name:'Peach',      hex:'#f7c89b' },
  { name:'Periwinkle', hex:'#aab8e8' },
  { name:'Lavender',   hex:'#c9a8e2' },
  { name:'Sky',        hex:'#90d4e8' },
  { name:'Butter',     hex:'#f0e090' },
  { name:'Rose',       hex:'#e8a0c0' },
];

// Fixed positions for the 7 paintable trees (spread around the world)
const PAINT_TREE_POSITIONS = [
  [  8, 0,  -5],
  [-10, 0,  -8],
  [ 15, 0,  10],
  [ -6, 0,  14],
  [  2, 0, -18],
  [-18, 0,   5],
  [ 12, 0, -16],
];

// Track all paintable tree data
const paintableTrees = [];

function makePaintableTree(worldPos, treeIdx) {
  const g   = new THREE.Group();
  const mat = paintMat();
  const v   = treeIdx % 3; // variants 0, 1, 2 only

  function P(geo, px, py, pz, ry=0, sx=1, sy=1, sz=1) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(px, py, pz);
    m.rotation.y = ry;
    m.scale.set(sx, sy, sz);
    m.castShadow = true;
    g.add(m);
    return m;
  }

  if(v === 0) {
    // Layered pine
    P(jitter(new THREE.CylinderGeometry(.22,.36,2.4,7), 0.04), 0,1.2,0);
    [[2.6,3.0,2.9],[2.1,2.6,4.8],[1.6,2.3,6.2],[1.0,2.0,7.4],[0.5,1.5,8.4]].forEach(([r,h,y],i)=>{
      P(jitter(new THREE.ConeGeometry(r,h,8),0.07), 0,y,0, i*0.35);
      if(i<3) P(jitter(new THREE.ConeGeometry(r*.62,h*.5,7),0.05), rng(-.3,.3), y-rng(.3,.6), rng(-.3,.3), i*0.9+0.5);
    });

  } else if(v === 1) {
    // Broad deciduous
    P(jitter(new THREE.CylinderGeometry(.28,.44,3.2,7),0.05), 0,1.6,0);
    P(jitter(new THREE.CylinderGeometry(.14,.20,1.6,5),0.03),-0.5,3.6, 0.2, 0.4);
    P(jitter(new THREE.CylinderGeometry(.14,.20,1.6,5),0.03), 0.5,3.4,-0.1,-0.3);
    [[0,5.8,0,2.3],[1.7,5.2,0.7,1.8],[-1.5,5.0,0.6,1.7],[0.5,7.0,-0.4,1.6],
     [-0.4,6.7,0.9,1.4],[1.0,4.6,1.3,1.4],[-0.8,4.8,-0.7,1.3]].forEach(([x,y,z,r])=>{
      P(jitter(new THREE.IcosahedronGeometry(r,1), r*0.15), x,y,z);
    });

  } else {
    // Willow
    P(jitter(new THREE.CylinderGeometry(.20,.30,4.8,6),0.04), 0,2.4,0);
    [[0,6.4,0,1.8],[1.3,5.9,0.7,1.4],[-1.2,5.7,0.6,1.3],[1.9,4.9,0.9,1.1],
     [-1.6,5.1,-0.5,1.0],[0.6,4.0,1.5,1.0],[0,7.4,0,1.2]].forEach(([x,y,z,r])=>{
      P(jitter(new THREE.IcosahedronGeometry(r,1), r*0.12), x,y,z, 0, 1,0.75,1);
    });
  }

  const groundY = getH(worldPos[0], worldPos[2]);
  g.position.set(worldPos[0], groundY, worldPos[2]);
  g.rotation.y = rng(0, Math.PI*2);
  const s = rng(0.9,1.3); g.scale.set(s,s,s);
  scene.add(g);

  paintableTrees.push({
    group: g, mat,
    worldPos: new THREE.Vector3(worldPos[0], groundY, worldPos[2]),
    colorIdx: treeIdx, painted: false,
  });
}
PAINT_TREE_POSITIONS.forEach((pos, i) => makePaintableTree(pos, i));

// ─── BACKGROUND TREES (regular B&W) ──────────────────────────────────────────────
function makeTree(v=0){
  const g=new THREE.Group();
  const leaf = {};
  const trunk = {};

  function A(geo, px,py,pz, ry=0, opts=leaf, sx=1,sy=1,sz=1){
    const m=new THREE.Mesh(geo, toonMat(opts));
    m.position.set(px,py,pz); m.rotation.y=ry; m.scale.set(sx,sy,sz);
    m.castShadow=m.receiveShadow=true; g.add(m); return m;
  }

  if(v===0){
    A(jitter(new THREE.CylinderGeometry(.22,.36,2.4,7),0.04), 0,1.2,0, 0, trunk);
    [[2.6,3.0,2.9],[2.1,2.6,4.8],[1.6,2.3,6.2],[1.0,2.0,7.4]].forEach(([r,h,y],i)=>{
      A(jitter(new THREE.ConeGeometry(r,h,8),0.07), 0,y,0, i*0.35);
      if(i<3) A(jitter(new THREE.ConeGeometry(r*.62,h*.5,7),0.05), rng(-.3,.3),y-rng(.3,.6),rng(-.3,.3), i*0.9+0.5);
    });
  }else if(v===1){
    A(jitter(new THREE.CylinderGeometry(.28,.44,3.2,7),0.05), 0,1.6,0, 0, trunk);
    [[0,5.8,0,2.3],[1.7,5.2,0.7,1.8],[-1.5,5.0,0.6,1.7],[0.5,7.0,-0.4,1.6],[-0.4,6.7,0.9,1.4]]
      .forEach(([x,y,z,r])=>{ A(jitter(new THREE.IcosahedronGeometry(r,1),r*0.15), x,y,z); });
  }else if(v===2){
    A(jitter(new THREE.CylinderGeometry(.20,.30,4.8,6),0.04), 0,2.4,0, 0, trunk);
    [[0,6.4,0,1.8],[1.3,5.9,0.7,1.4],[-1.2,5.7,0.6,1.3],[1.9,4.9,0.9,1.1]].forEach(([x,y,z,r])=>{
      A(jitter(new THREE.IcosahedronGeometry(r,1),r*0.12), x,y,z, 0, leaf, 1,0.75,1);
    });
  }else{
    A(jitter(new THREE.CylinderGeometry(.55,.75,2.6,9),0.09), 0,1.3,0, 0, trunk);
    [[0,4.8,0,1.6],[1.3,4.3,0.6,1.2],[-1.2,4.2,0.5,1.1],[0.4,5.5,-0.4,1.2]].forEach(([x,y,z,r])=>{
      A(jitter(new THREE.IcosahedronGeometry(r,1),r*0.16), x,y,z, 0, leaf, 1,0.78,1);
    });
  }
  return g;
}
function makeBush(){
  const g=new THREE.Group();
  add(g,new THREE.CylinderGeometry(.08,.12,.5,4),[0,.25,0]);
  [[0,.9,0,.7],[.5,.75,.3,.55],[-.4,.7,.2,.5],[.1,1.3,-.2,.45],[-.2,1.1,.5,.4]].forEach(([x,y,z,r])=>{
    const geo=new THREE.DodecahedronGeometry(r,0),pt=geo.attributes.position;
    for(let i=0;i<pt.count;i++){pt.setX(i,pt.getX(i)*(.9+Math.random()*.2));pt.setZ(i,pt.getZ(i)*(.9+Math.random()*.2));}
    geo.computeVertexNormals();add(g,geo,[x,y,z]);
  });
  return g;
}

function makeRock(sz=1){
  const g=new THREE.Group();
  const addR=(s,pos)=>{
    const geo=new THREE.IcosahedronGeometry(s,1),p=geo.attributes.position;
    for(let i=0;i<p.count;i++){p.setX(i,p.getX(i)*rng(.75,1.25));p.setY(i,p.getY(i)*rng(.45,.75));p.setZ(i,p.getZ(i)*rng(.75,1.25));}
    geo.computeVertexNormals();const m=new THREE.Mesh(geo,toonMat({hatch:guiP.hatch*.6}));m.position.set(...pos);m.castShadow=true;g.add(m);
  };
  addR(sz,[0,0,0]);
  if(Math.random()>.4) addR(sz*rng(.38,.62),[sz*rng(.6,1.0)*(Math.random()>.5?1:-1),sz*-.18,sz*rng(-.5,.5)]);
  return g;
}

function makeFlower(){
  const g=new THREE.Group();
  add(g,new THREE.CylinderGeometry(.028,.045,.5,5),[0,.25,0],0,toonMat({hatch:.4,bands:2}));
  const headY=0.62,type=Math.floor(Math.random()*3);
  const nP=type===2?7+Math.floor(Math.random()*3):5+Math.floor(Math.random()*3);
  for(let i=0;i<nP;i++){
    const a=(i/nP)*Math.PI*2+(type===2?rng(-.15,.15):0);
    const pGeo=new THREE.SphereGeometry(type===2?.10:.14,5,4);
    const pp=pGeo.attributes.position;
    if(type===0){for(let v=0;v<pp.count;v++){pp.setZ(v,pp.getZ(v)*.2);pp.setY(v,pp.getY(v)*1.7);}}
    else{for(let v=0;v<pp.count;v++) pp.setZ(v,pp.getZ(v)*.28);}
    pGeo.computeVertexNormals();
    const dist=type===2?.16:.21;
    const pm=new THREE.Mesh(pGeo,toonMat({hatch:.2,bands:3}));
    pm.position.set(Math.cos(a)*dist,headY,Math.sin(a)*dist);pm.rotation.y=a;g.add(pm);
  }
  const cm=new THREE.Mesh(new THREE.SphereGeometry(.09,7,5),toonMat({bands:2,hatch:.05,rim:.1}));
  cm.scale.set(1,1.3,1);cm.position.set(0,headY+.05,0);g.add(cm);
  return g;
}

// ─── scatter background flora ─────────────────────────────────────────────────
const isAbove=(x,z,m=.5)=>getH(x,z)>m;
const place=(x,z,yo=0)=>new THREE.Vector3(x,getH(x,z)+yo,z);
const onSlope=(x,z)=>{const h=getH(x,z),e=0.8;return Math.sqrt((getH(x+e,z)-h)**2+(getH(x,z+e)-h)**2)<0.75;};

// Minimum spacing — prevents things piling on top of each other
const placed = [];
const canPlace=(x,z,minDist)=>!placed.some(p=>Math.hypot(p[0]-x,p[1]-z)<minDist);
const tooClose=(x,z)=>paintableTrees.some(pt=>Math.hypot(pt.worldPos.x-x,pt.worldPos.z-z)<7);

// Trees: 40 background trees, min 5 units apart
for(let i=0;i<200;i++){
  const x=rng(-32,32),z=rng(-32,32);
  if(tooClose(x,z)||!canPlace(x,z,5)||!isAbove(x,z,.6)||!onSlope(x,z)||getH(x,z)>9) continue;
  const t=makeTree(Math.floor(Math.random()*3));
  t.position.copy(place(x,z)); t.rotation.y=rng(0,Math.PI*2);
  const s=rng(.7,1.2); t.scale.set(s,s,s); scene.add(t);
  // Give each background tree its own paintMat so endgame can color it
  const bgMat = paintMat();
  bgMat.uniforms.uFillProgress.value = 0.0;
  t.traverse(child => { if(child.isMesh) child.material = bgMat; });
  bgTreeMats.push(bgMat);
  placed.push([x,z]);
  if(placed.filter(p=>p).length>=40) break;
}

// Bushes: 35, min 3 units apart
const busPlaced=[];
for(let i=0;i<200;i++){
  const x=rng(-30,30),z=rng(-30,30);
  if(!isAbove(x,z,.4)||!onSlope(x,z)) continue;
  if(busPlaced.some(p=>Math.hypot(p[0]-x,p[1]-z)<3)) continue;
  const b=makeBush(); b.position.copy(place(x,z)); b.rotation.y=rng(0,Math.PI*2);
  const s=rng(.6,1.2); b.scale.set(s,s,s); scene.add(b);
  busPlaced.push([x,z]);
  if(busPlaced.length>=35) break;
}

// Rocks: 25, min 4 units apart
const rockPlaced=[];
for(let i=0;i<200;i++){
  const x=rng(-34,34),z=rng(-34,34);
  if(!isAbove(x,z,-.3)) continue;
  if(rockPlaced.some(p=>Math.hypot(p[0]-x,p[1]-z)<4)) continue;
  const r=makeRock(rng(.25,1.1)); r.position.copy(place(x,z,-.1)); r.rotation.y=rng(0,Math.PI*2); scene.add(r);
  rockPlaced.push([x,z]);
  if(rockPlaced.length>=25) break;
}

// Flowers: 80, min 2 units apart — clustered feel without carpet coverage
const florPlaced=[];
for(let i=0;i<600;i++){
  const x=rng(-28,28),z=rng(-28,28);
  if(!isAbove(x,z,.3)||getH(x,z)>7) continue;
  if(florPlaced.some(p=>Math.hypot(p[0]-x,p[1]-z)<2)) continue;
  const f=makeFlower(); f.position.copy(place(x,z)); f.rotation.y=rng(0,Math.PI*2);
  const s=rng(.65,1.2); f.scale.set(s,s,s); scene.add(f);
  florPlaced.push([x,z]);
  if(florPlaced.length>=80) break;
}

// ─── lighting ─────────────────────────────────────────────────────────────────
const sun=new THREE.DirectionalLight(0xffffff,2.0);
sun.position.set(20,50,15);sun.castShadow=true;
sun.shadow.mapSize.set(1024,1024);
sun.shadow.camera.left=-50;sun.shadow.camera.right=50;
sun.shadow.camera.top=50;sun.shadow.camera.bottom=-50;sun.shadow.camera.far=150;
scene.add(sun);
scene.add(new THREE.AmbientLight(0xffffff,0.5));

// ─── player ───────────────────────────────────────────────────────────────────
const pBody=new THREE.Group();
const addPart=(geo,pos,name)=>{
  const m=new THREE.Mesh(geo,toonMat());
  m.position.set(...pos);if(name)m.name=name;m.castShadow=true;pBody.add(m);
};
addPart(new THREE.BoxGeometry(.6,.8,.4),  [0,.4,0]);
addPart(new THREE.BoxGeometry(.5,.5,.5),  [0,1.1,0]);
addPart(new THREE.CylinderGeometry(.45,.45,.08,8),[0,1.38,0]);
addPart(new THREE.CylinderGeometry(.28,.32,.35,8),[0,1.6,0]);
addPart(new THREE.BoxGeometry(.22,.5,.22),[-.15,-.05,0],'leg0');
addPart(new THREE.BoxGeometry(.22,.5,.22),[ .15,-.05,0],'leg1');
pBody.position.set(0,3,4); scene.add(pBody);

// ─── PAINT COLOR PICKER UI ────────────────────────────────────────────────────
let selectedColorIdx = 0;

const palette = document.createElement('div');
palette.style.cssText = `
  position:fixed; bottom:28px; left:50%; transform:translateX(-50%);
  display:flex; gap:10px; align-items:center;
  background:rgba(255,255,255,0.75); backdrop-filter:blur(6px);
  padding:10px 18px; border-radius:32px;
  box-shadow:0 2px 12px rgba(0,0,0,0.12);
  font-family:monospace; font-size:12px; color:#333;
  pointer-events:all;
`;

const label = document.createElement('span');
label.textContent = 'Paint color:';
label.style.marginRight = '4px';
palette.appendChild(label);

const swatchEls = [];
PAINT_COLORS.forEach((c, i) => {
  const sw = document.createElement('button');
  sw.style.cssText = `
    width:28px; height:28px; border-radius:50%; border:3px solid transparent;
    background:${c.hex}; cursor:pointer; transition:transform 0.15s,border-color 0.15s;
    outline:none;
  `;
  sw.title = c.name;
  sw.onclick = () => selectColor(i);
  palette.appendChild(sw);
  swatchEls.push(sw);
});
document.body.appendChild(palette);

function selectColor(idx) {
  selectedColorIdx = idx;
  swatchEls.forEach((sw,i)=>{
    sw.style.borderColor = i===idx ? '#222' : 'transparent';
    sw.style.transform   = i===idx ? 'scale(1.25)' : 'scale(1)';
  });
}
selectColor(0);

// Paint prompt
const paintPrompt = document.createElement('div');
paintPrompt.style.cssText = `
  position:fixed; top:50%; left:50%; transform:translate(-50%,-50%);
  background:rgba(255,255,255,0.85); backdrop-filter:blur(4px);
  color:#1a1a1a; padding:10px 24px; border-radius:20px;
  font-family:'Georgia',serif; font-size:15px; pointer-events:none;
  opacity:0; transition:opacity 0.2s;
  box-shadow:0 2px 10px rgba(0,0,0,0.1);
`;
paintPrompt.textContent = 'Press E to paint';
document.body.appendChild(paintPrompt);

// ─── FONT ─────────────────────────────────────────────────────────────────────
const fontLink = document.createElement('link');
fontLink.rel = 'stylesheet';
fontLink.href = 'https://fonts.googleapis.com/css2?family=Klee+One:wght@400;600&display=swap';
document.head.appendChild(fontLink);

// ─── POEM ─────────────────────────────────────────────────────────────────────
const POEM_LINES = [
  { text: "when i was small,\ni painted the trees purple.",   italic: false },
  { text: "everyone said\ntrees aren't purple.",              italic: false },
  { text: "i said —\nmine are.",                             italic: true  },
  { text: "something about the wrong color\nfelt more right", italic: false },
  { text: "than any green\ni was handed.",                    italic: false },
  { text: "maybe the world\njust needed a different sky.",    italic: true  },
  { text: "it still does.",                                   italic: true  },
];

const styleEl = document.createElement('style');
styleEl.textContent = `
  @keyframes inkDrop {
    0%   { clip-path: circle(0% at 50% 58%); opacity:0; }
    18%  { opacity:1; }
    70%  { clip-path: circle(130% at 50% 58%); opacity:1; }
    100% { clip-path: circle(130% at 50% 58%); opacity:1; }
  }
  @keyframes lineRise {
    0%   { opacity:0; transform: translateY(22px); letter-spacing:0.22em; }
    100% { opacity:1; transform: translateY(0px);  letter-spacing:0.05em; }
  }
  @keyframes dotPop {
    0%   { transform:scale(0) rotate(-15deg); opacity:0; }
    65%  { transform:scale(1.5) rotate(6deg);  opacity:1; }
    100% { transform:scale(1.0) rotate(0deg);  opacity:1; }
  }
`;
document.head.appendChild(styleEl);


// ─── INTRO SCREEN ─────────────────────────────────────────────────────────────
const introEl = document.createElement('div');
introEl.style.cssText = `
  position:fixed; inset:0; z-index:200;
  display:flex; flex-direction:column; align-items:center; justify-content:center;
  background:#f4f0eb;
  font-family:'Klee One', cursive;
  transition: opacity 1.8s ease;
`;
introEl.innerHTML = `
  <div style="max-width:480px; text-align:center; padding:0 32px;">
    <div style="font-size:clamp(11px,1.4vw,14px); letter-spacing:0.28em; color:#b0a090; margin-bottom:24px; text-transform:lowercase;">a painted world</div>
    <div style="font-size:clamp(28px,4.2vw,46px); font-weight:400; color:#2a1f1a; line-height:1.5; margin-bottom:18px;">
      i used to paint<br>the trees purple.
    </div>
    <div style="font-size:clamp(13px,1.6vw,16px); color:#7a6a5a; line-height:1.85; margin-bottom:42px;">
      walk through this world and find<br>
      the seven glowing trees.<br>
      press <span style="background:#e8e0d8; padding:2px 9px; border-radius:6px; font-size:0.9em; letter-spacing:0.08em;">E</span> to paint each one.<br><br>
      <span style="font-size:0.88em; color:#a09080;">WASD or arrow keys to move &nbsp;·&nbsp; shift to run</span>
    </div>
    <button id="introBtn" style="
      font-family:'Klee One', cursive;
      font-size:clamp(13px,1.5vw,15px);
      color:#f4f0eb; background:#2a1f1a;
      border:none; padding:13px 38px; border-radius:32px;
      cursor:pointer; letter-spacing:0.12em;
      transition: transform 0.15s, background 0.2s;
    ">begin &nbsp;→</button>
  </div>
`;
document.body.appendChild(introEl);

// Animate the intro button hover
const introBtn = document.getElementById('introBtn');
introBtn.onmouseenter = () => { introBtn.style.transform='scale(1.05)'; introBtn.style.background='#4a3828'; };
introBtn.onmouseleave = () => { introBtn.style.transform='scale(1)';    introBtn.style.background='#2a1f1a'; };

let introGone = false;
introBtn.onclick = () => {
  if(introGone) return;
  introGone = true;
  introEl.style.opacity = '0';
  setTimeout(() => introEl.remove(), 1900);
};

// Small dot accent — animated subtly
const introDot = document.createElement('div');
introDot.style.cssText = `
  position:absolute; bottom:38px; left:50%; transform:translateX(-50%);
  display:flex; gap:8px;
`;
for(let i=0;i<7;i++){
  const d=document.createElement('div');
  d.style.cssText=`width:6px;height:6px;border-radius:50%;background:${
    ['#f2a7b8','#f7c89b','#aab8e8','#c9a8e2','#90d4e8','#f0e090','#e8a0c0'][i]
  };opacity:0.7;`;
  introDot.appendChild(d);
}
introEl.appendChild(introDot);


// Full-screen poem overlay
const overlay = document.createElement('div');
overlay.style.cssText = `
  position:fixed; inset:0;
  display:flex; flex-direction:column;
  align-items:center; justify-content:center;
  pointer-events:none; z-index:100;
  opacity:0;
`;
document.body.appendChild(overlay);

// Soft ink wash that blooms behind text
const inkWash = document.createElement('div');
inkWash.style.cssText = `position:absolute; inset:0; opacity:0;`;
overlay.appendChild(inkWash);

// Content wrapper
const textWrap = document.createElement('div');
textWrap.style.cssText = `
  position:relative; z-index:2;
  text-align:center;
  display:flex; flex-direction:column; align-items:center;
`;
overlay.appendChild(textWrap);

// Color ornament dot above text
const ornament = document.createElement('div');
ornament.style.cssText = `
  width:9px; height:9px; border-radius:50%;
  margin-bottom:22px; opacity:0;
`;
textWrap.appendChild(ornament);

// Main poem line
const poemText = document.createElement('div');
poemText.style.cssText = `
  font-family:'Klee One', 'Hiragino Kaku Gothic ProN', cursive;
  font-size: clamp(28px, 4.2vw, 50px);
  font-weight:400;
  line-height:1.6;
  letter-spacing:0.05em;
  color:#2a1f1a;
  white-space:pre-line;
  text-align:center;
  opacity:0;
`;
textWrap.appendChild(poemText);

// Tiny roman numeral counter below
const badge = document.createElement('div');
badge.style.cssText = `
  margin-top:30px;
  font-family:'Klee One', cursive;
  color:rgba(60,45,38,0.35); opacity:0;
`;
document.body.appendChild(badge); // keep in body so it's accessible
textWrap.appendChild(badge);

let paintedCount = 0;
let poemTimer = null;
const ROMAN = ['i','ii','iii','iv','v','vi','vii'];

function showPoemLine(idx) {
  const { text, italic } = POEM_LINES[idx];
  const color = PAINT_COLORS[idx].hex;

  if(poemTimer) clearTimeout(poemTimer);

  // Show overlay instantly
  overlay.style.transition = 'none';
  overlay.style.opacity    = '1';

  // Ink wash bloom
  inkWash.style.background = `radial-gradient(ellipse 60% 50% at 50% 56%, ${color}30 0%, transparent 70%)`;
  inkWash.style.animation  = 'none'; void inkWash.offsetWidth;
  inkWash.style.animation  = 'inkDrop 1.2s cubic-bezier(0.2,0.8,0.35,1) forwards';

  // Ornament dot
  ornament.style.background  = color;
  ornament.style.boxShadow   = `0 0 12px 3px ${color}99`;
  ornament.style.animation   = 'none'; void ornament.offsetWidth;
  ornament.style.animation   = 'dotPop 0.65s cubic-bezier(0.34,1.56,0.64,1) 0.15s forwards';

  // Text
  poemText.style.fontStyle = italic ? 'italic' : 'normal';
  poemText.style.color     = idx === 6 ? '#7a5a90' : '#2a1f1a';
  poemText.textContent     = text;
  poemText.style.animation = 'none'; void poemText.offsetWidth;
  poemText.style.animation = 'lineRise 1.0s cubic-bezier(0.16,1,0.3,1) 0.25s forwards';

  // Counter
  badge.style.animation = 'none'; void badge.offsetWidth;
  badge.style.animation = 'lineRise 0.8s ease 0.5s forwards';
  badge.style.color     = idx === 6 ? `${color}bb` : 'rgba(60,45,38,0.35)';
  badge.textContent     = idx < 6 ? `✦  ${ROMAN[idx]}  of  vii  ✦` : '✦  complete  ✦';

  // On final line, trigger endgame after poem fades
  if(idx === 6) setTimeout(triggerEndgame, 5500);

  // Hold then fade out
  poemTimer = setTimeout(() => {
    overlay.style.transition = 'opacity 1.6s ease';
    overlay.style.opacity    = '0';
    poemTimer = setTimeout(() => {
      poemText.style.animation = ornament.style.animation = badge.style.animation = 'none';
    }, 1700);
  }, 3500);
}

function updateBadge() { /* handled inside showPoemLine */ }

// ─── GUI ──────────────────────────────────────────────────────────────────────
const gui=new GUI({title:'✏️ Ink & Toon',width:240});
gui.add(guiP,'bands',2,6,1).name('Toon Bands').onChange(syncMats);
gui.add(guiP,'hatch',0,1,.01).name('Hatching').onChange(syncMats);
gui.add(guiP,'hatchAngle',0,180,1).name('Hatch Angle').onChange(syncMats);
gui.add(guiP,'rim',0,1.5,.05).name('Rim Light').onChange(syncMats);
gui.add(guiP,'ink',0.5,1,.01).name('Ink Darkness').onChange(syncMats);

// ─── PAINTING LOGIC ───────────────────────────────────────────────────────────
const PAINT_RADIUS = 6.0;
const _tmp = new THREE.Vector3();

// ─── PAINT ANIMATION SYSTEM ───────────────────────────────────────────────────
const paintAnims = [];

// Build a flat star shape in JS — 5-pointed flat disc
function makeStarGeo(r=0.18, points=5){
  const geo = new THREE.BufferGeometry();
  const verts = [];
  const inner = r * 0.42;
  verts.push(0,0,0); // centre
  for(let i=0;i<points*2;i++){
    const a = (i/points)*Math.PI - Math.PI/2;
    const rad = (i%2===0) ? r : inner;
    verts.push(Math.cos(a)*rad, Math.sin(a)*rad, 0);
  }
  const idx = [];
  for(let i=1;i<=points*2;i++) idx.push(0, i, (i%(points*2))+1);
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts,3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}
const starGeoCache = makeStarGeo();

function createSparkles(worldPos, color) {
  const group = new THREE.Group();
  const count = 14;
  const sparkles = [];
  for(let i=0;i<count;i++){
    const angle     = (i/count)*Math.PI*2 + rng(-0.3,0.3);
    const elevation = rng(0.4, 1.1);
    const speed     = rng(2.5, 5.5);
    const size      = rng(0.15, 0.35);
    const mat = new THREE.MeshBasicMaterial({
      color, transparent:true, opacity:1, side:THREE.DoubleSide, depthWrite:false
    });
    const mesh = new THREE.Mesh(starGeoCache, mat);
    mesh.scale.setScalar(size);
    // Spawn at a random height on the tree
    mesh.position.set(rng(-0.5,0.5), rng(1.5,6.5), rng(-0.5,0.5));
    // Random initial rotation
    mesh.rotation.z = rng(0, Math.PI*2);
    group.add(mesh);
    sparkles.push({
      mesh,
      vel: new THREE.Vector3(
        Math.cos(angle)*speed * elevation,
        rng(5,11),
        Math.sin(angle)*speed * elevation
      ),
      spin:   rng(-4,4),
      gravity: rng(8,14),
      delay:   rng(0,0.25), // stagger so they don't all pop at once
    });
  }
  group.position.copy(worldPos);
  scene.add(group);
  return { group, sparkles };
}

function tryPaint(treeData) {
  const c = new THREE.Color(PAINT_COLORS[selectedColorIdx].hex);
  treeData.mat.uniforms.uPaintColor.value.copy(c);
  treeData.mat.uniforms.uGlow.value    = 0.0;
  treeData.mat.uniforms.uInRange.value = 0.0;

  if(!treeData.painted){
    treeData.painted = true;
    paintedCount++;
    showPoemLine(paintedCount - 1);
    updateBadge();
  }

  const baseScale = treeData.group.scale.x;
  const sparkles  = createSparkles(treeData.worldPos, c);
  paintAnims.push({
    group:       treeData.group,
    mat:         treeData.mat,
    baseScale,
    t:           0,
    duration:    1.2,   // longer = floatier
    sparkles,
  });
}

function updatePaintAnims(dt) {
  for(let i = paintAnims.length-1; i>=0; i--){
    const a = paintAnims[i];
    a.t += dt / a.duration;
    const p = Math.min(a.t, 1.0);

    // ── Ink bleed: fill progress drives the rising watercolor front ────────────
    // Ease-in-out so it starts slow, floods fast in middle, settles at top
    const fillEase = p < 0.5
      ? 2*p*p
      : 1 - Math.pow(-2*p+2,2)/2;
    a.mat.uniforms.uFillProgress.value = fillEase * 1.6; // overshoot more so tip always fills

    // ── Squash & stretch — slower, floatier ─────────────────────────────────────
    let scaleY=1, scaleXZ=1;
    if(p < 0.12){
      const s=p/0.12;
      scaleY=1.0-0.18*s; scaleXZ=1.0+0.09*s;
    } else if(p < 0.40){
      const s=(p-0.12)/0.28;
      // Gentle elastic ease
      scaleY=0.82+0.42*s; scaleXZ=1.09-0.18*s;
    } else if(p < 0.65){
      const s=(p-0.40)/0.25;
      scaleY=1.24-0.30*s; scaleXZ=0.91+0.12*s;
    } else {
      const s=(p-0.65)/0.35;
      const wobble=Math.sin(s*Math.PI*2.5)*0.03*Math.exp(-s*3);
      scaleY=0.94+0.06*s+wobble; scaleXZ=1.03-0.03*s-wobble*0.5;
    }
    a.group.scale.set(a.baseScale*scaleXZ, a.baseScale*scaleY, a.baseScale*scaleXZ);

    // ── Sparkles ─────────────────────────────────────────────────────────────────
    if(a.sparkles){
      const { group:pg, sparkles } = a.sparkles;
      sparkles.forEach(sp=>{
        const age = Math.max(0, p - sp.delay/(a.duration));
        if(age <= 0){ sp.mesh.visible=false; return; }
        sp.mesh.visible = true;
        sp.vel.y -= sp.gravity * dt;
        sp.mesh.position.x += sp.vel.x * dt;
        sp.mesh.position.y += sp.vel.y * dt;
        sp.mesh.position.z += sp.vel.z * dt;
        sp.mesh.rotation.z += sp.spin * dt;
        // Scale: pop up then shrink
        const life = Math.min(age * 3.5, 1.0);
        const popScale = life < 0.2 ? life/0.2 : 1.0 - (life-0.2)/0.8;
        sp.mesh.scale.setScalar(sp.mesh.scale.x > 0
          ? THREE.MathUtils.lerp(sp.mesh.scale.x, popScale * (sp.vel.length() > 1 ? 0.35 : 0.2), 0.3)
          : popScale * 0.3
        );
        sp.mesh.material.opacity = Math.max(0, 1.0 - age*1.4);
      });
      if(p >= 1.0) scene.remove(pg);
    }

    if(a.t >= 1.0){
      a.group.scale.setScalar(a.baseScale);
      paintAnims.splice(i,1);
    }
  }
}



// Key state for E (edge-triggered)
let ePrev = false;

// ─── animate ──────────────────────────────────────────────────────────────────
const clock=new THREE.Clock();
let pAngle=0, camAngle=0, legSwing=0, moving=false;

// Camera: stays well above the terrain, higher offset, slow smooth follow
const camDesired = new THREE.Vector3(0, 12, 18);
const camActual  = new THREE.Vector3(0, 12, 18);
const camTgt     = new THREE.Vector3(0,  3,  4);
camera.position.copy(camActual);
// Offset is behind and above the character in world space (not rotated with facing)
// We fix the camera angle by building the offset from pAngle so it's always behind
const CAM_HEIGHT  = 13;   // high up so trees don't block
const CAM_BEHIND  = 16;   // far back
const CAM_LERP    = 1.2;  // very sluggish — barely reacts to turning
const CAM_TGT_LERP= 2.5;

function animate(){
  requestAnimationFrame(animate);
  const dt=Math.min(clock.getDelta(),.05);
  const elapsed=clock.getElapsedTime();
  timeUniform.value = elapsed;

  // Movement
  const spd=(keys.ShiftLeft||keys.ShiftRight)?8:4.5;
  const md=new THREE.Vector3(),cf=new THREE.Vector3();
  camera.getWorldDirection(cf);cf.y=0;cf.normalize();
  const cr=new THREE.Vector3().crossVectors(cf,new THREE.Vector3(0,1,0));
  if(keys.KeyW||keys.ArrowUp)    md.addScaledVector(cf, 1);
  if(keys.KeyS||keys.ArrowDown)  md.addScaledVector(cf,-1);
  if(keys.KeyA||keys.ArrowLeft)  md.addScaledVector(cr,-1);
  if(keys.KeyD||keys.ArrowRight) md.addScaledVector(cr, 1);
  moving=md.lengthSq()>0;
  if(moving){
    md.normalize();pBody.position.addScaledVector(md,spd*dt);
    pBody.position.x=Math.max(-36,Math.min(36,pBody.position.x));
    pBody.position.z=Math.max(-36,Math.min(36,pBody.position.z));
    pBody.position.y=Math.max(getH(pBody.position.x,pBody.position.z),.3);
    pAngle=Math.atan2(md.x,md.z); pBody.rotation.y=pAngle; legSwing+=dt*spd*3;
  }
  // Camera angle lazily chases player facing — this is what kills jitter
  // Shortest-path lerp on angle
  let da = pAngle - camAngle;
  while(da >  Math.PI) da -= Math.PI*2;
  while(da < -Math.PI) da += Math.PI*2;
  camAngle += da * Math.min(dt * 1.8, 1.0);
  const lL=pBody.getObjectByName('leg0'),lR=pBody.getObjectByName('leg1');
  if(lL)lL.rotation.x=moving?Math.sin(legSwing)*.5:0;
  if(lR)lR.rotation.x=moving?Math.sin(legSwing+Math.PI)*.5:0;

  // ── CAMERA: lazy follow, fixed high angle, doesn't snap to facing ──────────
  // Desired: use a smoothed angle that only slowly chases pAngle
  // This kills the jitter when you tap a key
  const behindAngle = camAngle - Math.PI;
  camDesired.set(
    pBody.position.x + Math.sin(behindAngle) * CAM_BEHIND,
    pBody.position.y + CAM_HEIGHT,
    pBody.position.z + Math.cos(behindAngle) * CAM_BEHIND
  );
  // Hard floor: always above terrain + generous clearance (trees won't block view)
  const terrainUnderCam = getH(camDesired.x, camDesired.z);
  camDesired.y = Math.max(camDesired.y, terrainUnderCam + 6.0);

  // Slow lerp = low sensitivity, feels weighty
  camActual.lerp(camDesired, CAM_LERP * dt);
  camera.position.copy(camActual);

  // Look-at target: slightly above the player's head
  const tgtPos = pBody.position.clone().add(new THREE.Vector3(0, 2.0, 0));
  camTgt.lerp(tgtPos, CAM_TGT_LERP * dt);
  camera.lookAt(camTgt);

  // ── UPDATE PAINT ANIMATIONS ─────────────────────────────────────────────────
  updatePaintAnims(dt);

  // Update paintable trees: glow, range, proximity prompt
  let nearTree = null;
  let nearDist  = Infinity;

  paintableTrees.forEach(pt => {
    _tmp.copy(pt.worldPos);
    const dist = pBody.position.distanceTo(_tmp);
    const inRange = dist < PAINT_RADIUS;
    const u = pt.mat.uniforms;

    if(!pt.painted){
      u.uGlow.value    = 1.0;
      u.uInRange.value = THREE.MathUtils.lerp(u.uInRange.value, inRange?1.0:0.0, dt*6);
    }

    if(inRange && !pt.painted && dist < nearDist){
      nearDist  = dist;
      nearTree  = pt;
    }
  });

  // Show/hide paint prompt
  paintPrompt.style.opacity = nearTree ? '1' : '0';
  if(nearTree){
    const colorName = PAINT_COLORS[selectedColorIdx].name;
    paintPrompt.textContent = `Press E to paint ${colorName}`;
    paintPrompt.style.borderLeft = `4px solid ${PAINT_COLORS[selectedColorIdx].hex}`;
  }

  // E to paint (edge-triggered)
  const eNow = !!keys.KeyE;
  if(eNow && !ePrev && nearTree) tryPaint(nearTree);
  ePrev = eNow;

  updateEndgame(dt);
  renderer.render(scene,camera);
}

window.addEventListener('resize',()=>{
  camera.aspect=window.innerWidth/window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth,window.innerHeight);
});

animate();