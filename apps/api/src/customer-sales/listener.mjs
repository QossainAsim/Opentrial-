import {createServer} from 'node:http';
import {once} from 'node:events';

// Node Request/Response adapter; keep cookies intact and limit the request body.
export async function listenCustomerSales({handle,appOrigin,port=3000,host='127.0.0.1'}) {
  const server=createServer(async (req,res)=>{
    try {
      const base=appOrigin??`http://${host}:${server.address().port}`;
      const url=new URL(req.url,base);
      if(!req.url.startsWith('/')||url.origin!==new URL(base).origin){req.resume();return respondError(res,400,'Invalid URL.');}
      let body;
      if(!['GET','HEAD'].includes(req.method)){
        const chunks=[];let size=0;
        for await(const chunk of req.iterator({destroyOnReturn:false})){
          size+=chunk.length;
          if(size>64*1024){req.resume();return respondError(res,413,'Request too large.');}
          chunks.push(chunk);
        }
        body=Buffer.concat(chunks,size);
      }
      const response=await handle(new Request(url,{method:req.method,headers:req.headers,body}));
      const headers=Object.fromEntries(response.headers),cookies=response.headers.getSetCookie();
      if(cookies.length)headers['set-cookie']=cookies;
      res.writeHead(response.status,headers).end(response.body?Buffer.from(await response.arrayBuffer()):undefined);
    }catch(error){
      // Do not log request content, passwords, cookies or database values.
      console.error('Customer/sales request failed:',error.code??error.name??'Error');
      if(!res.destroyed&&!res.headersSent)respondError(res,500,'Could not complete request. Try again.');
    }
  });
  server.listen(port,host);await once(server,'listening');
  return {port:server.address().port,close:()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()))};
}
function respondError(res,status,message){res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:{message}}));}
