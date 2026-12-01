// Co-activation test for our adaptation extension (not ORGaNICs):
// two tones played together should learn mutual suppression; the same two tones
// alternating (never together) should not.
const {OrganicsCore}=require('../worklet.js'); const fs=48000;
function run(c,x){const n=x.length,o=[new Float32Array(n),new Float32Array(n)];for(let t=0;t<n;t+=128)c.process([x.subarray(t,t+128),x.subarray(t,t+128)],[o[0].subarray(t,t+128),o[1].subarray(t,t+128)],128);}
for (const alt of [false, true]) {
  const c=new OrganicsCore(fs,2,{params:{adaptOn:true,poolWidth:2,tauW:3,tauSigma:3}}); const n=fs*10,x=new Float32Array(n);
  for(let i=0;i<n;i++){ const ph=Math.floor(i/(fs*0.5))%2; const a1 = alt ? (ph===0) : 1, a2 = alt ? (ph===1) : 1;
    x[i]=0.3*a1*Math.sin(2*Math.PI*500*i/fs)+0.3*a2*Math.sin(2*Math.PI*4000*i/fs); }
  run(c,x); const bi=f=>{let b=0;for(let j=0;j<c.nBands;j++)if(Math.abs(c.bandHz[j]-f)<Math.abs(c.bandHz[b]-f))b=j;return b;};
  const j=bi(500),k=bi(4000),u=bi(150);
  console.log(alt?'ALTERNATING ':'TOGETHER    ','ΔW 500↔4k', c.dW[j*c.nBands+k].toFixed(3), '/', c.dW[k*c.nBands+j].toFixed(3), '  150 Hz (silent) ↔ 4k', c.dW[u*c.nBands+k].toFixed(3));
}
