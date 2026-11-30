import http from 'node:http';
import {stat} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {resolve,extname,sep} from 'node:path';
const base=resolve('dist');
const mime={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.wasm':'application/wasm','.png':'image/png','.txt':'text/plain; charset=utf-8'};
const port=Number(process.env.PORT||8093);
const bindAddress=process.env.FLIPPER_BIND || '127.0.0.1';
http.createServer(async(req,res)=>{
  try{
    if(!['GET','HEAD'].includes(req.method)){res.writeHead(405,{Allow:'GET, HEAD'}).end();return;}
    let route=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
    if(route.endsWith('/'))route+='index.html';
    const path=resolve(base,'.'+route);if(!path.startsWith(base+sep))throw Error();
    const file=await stat(path);if(!file.isFile())throw Error();
    const headers={'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Content-Type':mime[extname(path)]||'application/octet-stream','Accept-Ranges':'bytes'};
    let start=0,end=file.size-1,status=200;
    if(req.headers.range){
      const range=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      if(!range||(!range[1]&&!range[2])){res.writeHead(416,{'Content-Range':'bytes */'+file.size}).end();return;}
      start=range[1]?Number(range[1]):Math.max(0,file.size-Number(range[2]));
      end=range[1]&&range[2]?Math.min(Number(range[2]),end):end;
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end<start||start>=file.size){res.writeHead(416,{'Content-Range':'bytes */'+file.size}).end();return;}
      headers['Content-Range']='bytes '+start+'-'+end+'/'+file.size;status=206;
    }
    headers['Content-Length']=end-start+1;res.writeHead(status,headers);
    if(req.method==='HEAD'||!file.size){res.end();return;}
    const stream=createReadStream(path,{start,end});stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());stream.pipe(res);
  }catch{if(!res.headersSent)res.writeHead(404);res.end();}
}).listen(port,bindAddress,()=>console.log('HTTP server: http://'+bindAddress+':'+port));
