const {OrganicsCore}=require('../worklet.js'); const fs=48000;
function run(c,x){const n=x.length,o=[new Float32Array(n),new Float32Array(n)];for(let t=0;t<n;t+=128)c.process([x.subarray(t,t+128),x.subarray(t,t+128)],[o[0].subarray(t,t+128),o[1].subarray(t,t+128)],128);return o[0];}
const rms=(x,a,b)=>{let s=0;for(let i=a;i<b;i++)s+=x[i]*x[i];return 20*Math.log10(Math.sqrt(s/(b-a))*Math.SQRT2+1e-12);};
for (const on of [false,true]) {
  const c=new OrganicsCore(fs,2,{params:{adaptOn:on,sigmaDb:-30,depth:0.75,poolWidth:2,tauSigma:4,tauW:6,makeupDb:0}});
  // probe 1kHz -35dB for 1s, adaptor 1kHz -6dB for 10s, probe again 1s, then 20s silence-ish probe at 30s
  const seg=[[1,0.0178],[10,0.5],[1,0.0178],[20,0.0],[1,0.0178]]; let n=0; seg.forEach(s=>n+=s[0]*fs);
  const x=new Float32Array(n); let t=0, marks=[]; for(const [d,A] of seg){marks.push(t);for(let i=0;i<d*fs;i++,t++)x[t]=A*Math.sin(2*Math.PI*1000*t/fs);}
  const y=run(c,x);
  const p1=rms(y,marks[0]+fs*0.5,marks[0]+fs*0.9), p2=rms(y,marks[2]+fs*0.3,marks[2]+fs*0.7), p3=rms(y,marks[4]+fs*0.5,marks[4]+fs*0.9);
  const ad=rms(y,marks[1]+fs*0.3,marks[1]+fs*0.6), adEnd=rms(y,marks[1]+fs*9.4,marks[1]+fs*9.9);
  console.log(on?'ADAPT ON ':'ADAPT OFF','probe before',p1.toFixed(1),'| adaptor early',ad.toFixed(1),'late',adEnd.toFixed(1),'| probe after',p2.toFixed(1),'| probe 20s later',p3.toFixed(1));
}
// W reweighting: two tones co-active (500 Hz + 4 kHz), check dW between their bands
{ const c=new OrganicsCore(fs,2,{params:{adaptOn:true,poolWidth:2,tauW:3,tauSigma:3}}); const n=fs*8,x=new Float32Array(n);for(let i=0;i<n;i++)x[i]=0.3*Math.sin(2*Math.PI*500*i/fs)+0.3*Math.sin(2*Math.PI*4000*i/fs);
  run(c,x); const bi=f=>{let b=0;for(let j=0;j<c.nBands;j++)if(Math.abs(c.bandHz[j]-f)<Math.abs(c.bandHz[b]-f))b=j;return b;}; const j=bi(500),k=bi(4000),u=bi(150);
  console.log('dW 500->4k',c.dW[j*c.nBands+k].toFixed(3),' 4k->500',c.dW[k*c.nBands+j].toFixed(3),' 150->4k (inactive)',c.dW[u*c.nBands+k].toFixed(3),' W0 500<-4k',c.W[j*c.nBands+k].toExponential(1)); }
