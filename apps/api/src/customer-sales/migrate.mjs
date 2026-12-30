import pg from 'pg';
import {readdir,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';

const defaultMigrations=new URL('../../../../db/migrations/',import.meta.url);
// New isolated database or an already tracked database only. Never silently
// overwrite existing schema: changed checksums or table collisions abort.
export async function migrate(pool,{directory=defaultMigrations}={}){
  const files=(await readdir(directory)).filter(name=>/^\d+_[\w]+\.sql$/.test(name)).sort();
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(58112937)');
    await client.query('CREATE TABLE IF NOT EXISTS ordertrail_schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    for(const name of files){
      const sql=await readFile(new URL(name,directory),'utf8');
      const checksum=createHash('sha256').update(sql).digest('hex');
      const {rows:[previous]}=await client.query('SELECT checksum FROM ordertrail_schema_migrations WHERE name=$1',[name]);
      if(previous){if(previous.checksum!==checksum)throw new Error(`Migration ${name} differs from the applied checksum.`);continue;}
      await client.query(sql);await client.query('INSERT INTO ordertrail_schema_migrations(name,checksum) VALUES($1,$2)',[name,checksum]);
    }
    await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(!process.env.DATABASE_URL)throw new Error('Set DATABASE_URL for the intended database.');
  const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});
  try{await migrate(pool);console.log('Migrations complete.');}finally{await pool.end();}
}
