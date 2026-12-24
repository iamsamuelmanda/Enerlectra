import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
const utility=await readFile(new URL('../client/src/lib/personal-preferences.ts',import.meta.url),'utf8');
const component=await readFile(new URL('../client/src/components/PersonalPreferencesSettings.tsx',import.meta.url),'utf8');
const consoleSource=await readFile(new URL('../client/src/pages/Console.tsx',import.meta.url),'utf8');
test('personal preferences validate IANA time zones and default safely to the device zone',()=>{assert.match(utility,/Intl\.DateTimeFormat\(\)\.resolvedOptions\(\)\.timeZone/);assert.match(utility,/new Intl\.DateTimeFormat\('en', \{ timeZone: value\.timeZone \}\)/);assert.match(utility,/hourCycle/);});
test('preferences persist only as display metadata and do not become authorization state',()=>{assert.match(component,/supabase\.auth\.updateUser/);assert.match(component,/enerlectra_preferences/);assert.match(component,/This never changes anyone’s permissions/);assert.doesNotMatch(component,/role_id|organization\.manage|permissions\.includes/);});
test('personal preferences are accessible from Settings',()=>{assert.match(consoleSource,/PersonalPreferencesSettings/);assert.match(consoleSource,/\['preferences', 'Preferences'/);});
