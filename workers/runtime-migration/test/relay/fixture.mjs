import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
export async function makeDb(){
 const db=new PGlite();
 await db.exec("create role service_role;create role authenticated;create role anon;create schema extensions;create function extensions.digest(b bytea,a text) returns bytea language sql immutable as 'select sha256(b)';create function extensions.digest(b text,a text) returns bytea language sql immutable as 'select sha256(convert_to(b,''UTF8''))';");
 await db.exec(await readFile(new URL('../../../../supabase/v2/migrations/259_webhook_relay_inbox.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../../sql/relay_lease.sql',import.meta.url),'utf8'));
 const secret='synthetic-relay-secret-32-bytes-only';await db.query("insert into private.webhook_relay_secret values(encode(extensions.digest($1::text,'sha256'),'hex'))",[secret]);
 return {db,secret};
}
