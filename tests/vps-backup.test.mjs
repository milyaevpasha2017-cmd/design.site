import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,lstat,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {dailyBackup} from '../vps/daily-backup.mjs';

test('WAL snapshots rotate atomically, preserve a one-time baseline and remain bounded',async()=>{
  const root=await mkdtemp(join(tmpdir(),'epiphany-daily-')),source=join(root,'source.sqlite'),directory=join(root,'backups');
  const db=new DatabaseSync(source);
  try{
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE example (value TEXT);');
    db.prepare('INSERT INTO example VALUES (?)').run('initial 👩🏽‍🎨');
    await assert.rejects(dailyBackup({source,directory}),/Initialize/);
    const first=await dailyBackup({source,directory,initializeBaseline:true});
    const baseline=await readFile(first.baseline);
    db.prepare('INSERT INTO example VALUES (?)').run('new content');
    await dailyBackup({source,directory,initializeBaseline:true});
    assert.deepEqual(await readFile(first.baseline),baseline);
    const copy=new DatabaseSync(first.destination,{readOnly:true});
    try{assert.equal(copy.prepare('SELECT count(*) AS n FROM example').get().n,2);}finally{copy.close();}
    const latest=await readFile(first.destination);
    await assert.rejects(dailyBackup({source:join(root,'missing.sqlite'),directory}));
    assert.deepEqual(await readFile(first.destination),latest);
    assert.deepEqual((await readdir(directory)).sort(),['baseline.sqlite','latest.sqlite']);
    if(process.platform!=='win32'){
      assert.equal((await lstat(first.baseline)).mode&0o777,0o400);
      assert.equal((await lstat(first.destination)).mode&0o777,0o600);
      assert.equal((await lstat(directory)).mode&0o777,0o700);
    }
  }finally{db.close();await rm(root,{recursive:true,force:true});}
});

test('corrupt baseline stops rotation without losing the latest valid snapshot',async()=>{
  const root=await mkdtemp(join(tmpdir(),'epiphany-corrupt-')),source=join(root,'source.sqlite'),directory=join(root,'backups');
  const db=new DatabaseSync(source);
  try{
    db.exec('CREATE TABLE example (value TEXT)');
    await mkdir(directory);
    await writeFile(join(directory,'baseline.sqlite'),'invalid database');
    await writeFile(join(directory,'latest.sqlite'),'previous copy');
    await assert.rejects(dailyBackup({source,directory}));
    assert.equal(await readFile(join(directory,'latest.sqlite'),'utf8'),'previous copy');
  }finally{db.close();await rm(root,{recursive:true,force:true});}
});
