import {mkdir,lstat,chmod,unlink,realpath,rename,link,open} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {backupDatabase} from './backup.mjs';

async function regularFile(path,{optional=false}={}){
  try{
    const info=await lstat(path);
    if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1||info.uid!==(process.getuid?.()??info.uid))throw new Error('Unsafe backup file: '+path);
    return true;
  }catch(error){if(optional&&error.code==='ENOENT')return false;throw error;}
}

function verify(path){
  const db=new DatabaseSync(path,{readOnly:true});
  try{if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw new Error('Backup integrity check failed');}
  finally{db.close();}
}

async function syncFile(path){const file=await open(path,'r+');try{await file.sync();}finally{await file.close();}}
async function syncDirectory(path){
  if(process.platform==='win32')return;
  const dir=await open(path,'r');try{await dir.sync();}finally{await dir.close();}
}

export async function dailyBackup({source='/var/lib/epiphany/state.sqlite',directory='/var/backups/epiphany',initializeBaseline=false}={}){
  await mkdir(directory,{recursive:true,mode:0o700});
  const info=await lstat(directory);
  if(!info.isDirectory()||info.isSymbolicLink()||info.uid!==(process.getuid?.()??info.uid))throw new Error('Unsafe backup directory');
  await chmod(directory,0o700);
  const baseline=join(directory,'baseline.sqlite'),destination=join(directory,'latest.sqlite');
  const hasBaseline=await regularFile(baseline,{optional:true});
  if(!hasBaseline&&!initializeBaseline)throw new Error('Initialize the protected baseline before enabling daily backups');
  if(hasBaseline)verify(baseline);
  await regularFile(destination,{optional:true});
  const temporary=join(directory,`.pending-${randomUUID()}.sqlite`);
  try{
    await backupDatabase(source,temporary);
    await syncFile(temporary);
    if(!hasBaseline){
      // An exclusive link refuses to replace an existing baseline, even in a race.
      await chmod(temporary,0o400);
      await link(temporary,baseline);
      await unlink(temporary);
      await syncDirectory(directory);
      await backupDatabase(source,temporary);
      await syncFile(temporary);
    }
    // Same-filesystem atomic replacement: a failed snapshot retains yesterday's copy.
    await rename(temporary,destination);
    await syncDirectory(directory);
    return {destination,baseline};
  }finally{await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}
}

if(process.argv[1]&&await realpath(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.slice(2).some(arg=>arg!=='--initialize-baseline'))throw new Error('Unknown backup option');
  process.umask(0o077);
  await dailyBackup({initializeBaseline:process.argv.includes('--initialize-baseline')});
  console.log('Verified latest.sqlite saved; baseline.sqlite preserved');
}
