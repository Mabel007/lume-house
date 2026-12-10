import {createServer as viteServer} from 'vite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname,basename} from 'node:path';
export async function createServer(options={}) {
  const parent=resolve(tmpdir());
  const cacheDir=mkdtempSync(join(parent,'lume-vite-test-'));
  const cleanup=()=>{
    if(dirname(resolve(cacheDir))!==parent || !basename(cacheDir).startsWith('lume-vite-test-')) throw new Error('Unexpected test cache path');
    // Windows can briefly report ENOTEMPTY while Vite closes transient deps.
    // Bounded retries keep the path guard intact without flaky cleanup failures.
    rmSync(cacheDir,{recursive:true,force:true,maxRetries:5,retryDelay:50});
  };
  try {
    // SSR tests do not consume file-change events. Disabling HMR alone leaves
    // Vite's recursive root watcher running and can starve module loads.
    // SSR fixtures do not need browser dependency discovery, which can leave
    // an optimizer write in flight while Windows removes the temporary cache.
    const server=await viteServer({...options,cacheDir,optimizeDeps:{noDiscovery:true,...options.optimizeDeps},server:{...options.server,hmr:false,ws:false,watch:null}});
    const close=server.close.bind(server);
    let closing;
    server.close=()=>closing??=(async()=>{try{await close();}finally{cleanup();}})();
    return server;
  } catch(error) {cleanup();throw error;}
}
