const {OrganicsCore}=require('../worklet.js');
const fs=48000;
function run(core,sig){ // sig: Float32Array mono -> stereo same
  const n=sig.length, out=[new Float32Array(n),new Float32Array(n)];
  for(let t=0;t<n;t+=128){const m=Math.min(128,n-t);
    const ins=[sig.subarray(t,t+m),sig.subarray(t,t+m)]; const outs=[out[0].subarray(t,t+m),out[1].subarray(t,t+m)];
    core.process(ins,outs,m);}
  return out;
}
function rms(x,a,b){let s=0;for(let i=a;i<b;i++)s+=x[i]*x[i];return Math.sqrt(s/(b-a));}
// 1. reconstruction with depth 0
{ const c=new OrganicsCore(fs,2,{params:{depth:0}}); const n=fs; const x=new Float32Array(n);
  for(let i=0;i<n;i++)x[i]=Math.random()*2-1; const [y]=run(c,x); let e=0,L=c.latency;
  for(let i=L+2000;i<n;i++)e=Math.max(e,Math.abs(y[i]-x[i-L])); console.log('recon max err (depth0):',e.toExponential(2),'latency',L);}
// 2. static transfer: sine amplitude sweep, self-only pool
const sig=-30,d=0.75;
for(const f of [100,1000,5000]) { let line=[];
 for(const AdB of [-60,-40,-30,-20,-10,0]){
  const c=new OrganicsCore(fs,2,{params:{sigmaDb:sig,depth:d,poolWidth:0,Ty:30,taua:60}});
  const n=fs*1.5,A=Math.pow(10,AdB/20),x=new Float32Array(n);for(let i=0;i<n;i++)x[i]=A*Math.sin(2*Math.PI*f*i/fs);
  const [y]=run(c,x); const o=20*Math.log10(rms(y,n-fs/2,n)*Math.SQRT2);
  const s=Math.pow(10,sig/20); const pred=20*Math.log10(A*Math.pow(s/Math.sqrt(s*s+A*A),d));
  line.push(`${AdB}->${o.toFixed(1)} (pred ${pred.toFixed(1)})`);}
 console.log(f+'Hz',line.join(' | '));}
// 3. timing: tone burst, measure GR time course & tau_eff
{ const c=new OrganicsCore(fs,2,{params:{sigmaDb:-40,depth:1,poolWidth:0,Ty:30,taua:20}});
  const n=fs*2,x=new Float32Array(n); for(let i=0;i<n;i++)x[i]=(i>fs*0.5&&i<fs*1.2?0.5:0.005)*Math.sin(2*Math.PI*1000*i/fs);
  const [y]=run(c,x); let s=''; for(let t=0.45;t<1.6;t+=0.05){const a=Math.floor(t*fs);s+=`${t.toFixed(2)}:${(20*Math.log10(rms(y,a,a+480)*Math.SQRT2+1e-9)).toFixed(1)} `;} console.log('burst out dB:',s);}
// 4. CPU
{ const c=new OrganicsCore(fs,2,{params:{poolWidth:3}}); const n=fs*10,x=new Float32Array(n);for(let i=0;i<n;i++)x[i]=(Math.random()*2-1)*0.3;
  const t0=Date.now(); run(c,x); console.log('10 s audio processed in',Date.now()-t0,'ms');}
// 5. hold: feed tone then hold
{ const c=new OrganicsCore(fs,2,{params:{sigmaDb:-30,depth:0.75,poolWidth:1,readout:0}});
  const n=fs*3,x=new Float32Array(n); for(let i=0;i<n;i++)x[i]=(i<fs?0.3:0)*Math.sin(2*Math.PI*440*i/fs);
  const out=[new Float32Array(n),new Float32Array(n)];
  for(let t=0;t<n;t+=128){ if(t>=fs*0.9) c.params.hold=true; c.process([x.subarray(t,t+128),x.subarray(t,t+128)],[out[0].subarray(t,t+128),out[1].subarray(t,t+128)],128);}
  console.log('hold: out dB at 0.5s',(20*Math.log10(rms(out[0],fs*0.5,fs*0.6)*Math.SQRT2)).toFixed(1),' 2s',(20*Math.log10(rms(out[0],fs*2,fs*2.1)*Math.SQRT2)).toFixed(1),' 2.9s',(20*Math.log10(rms(out[0],fs*2.8,fs*2.9)*Math.SQRT2)).toFixed(1));
  // dominant freq during hold via zero crossings
  let zc=0;for(let i=fs*2;i<fs*2.5;i++) if(out[0][i-1]<0&&out[0][i]>=0)zc++; console.log('hold freq ~',zc*2,'Hz');}
