import test from 'node:test';
import assert from 'node:assert/strict';
import {
 invitationFromHash, invitationToken, invitationProblem, pendingInvitation, retainInvitation, clearPendingInvitation,
} from '../client/src/lib/invitation-recovery.ts';

test('invitation errors give account recovery without showing internal codes', () => {
 const wrongAccount = invitationProblem('INVITATION_EMAIL_MISMATCH',403);
 assert.equal(wrongAccount.needsSignIn,true);
 assert.match(wrongAccount.message,/Switch to the account that received it/);
 assert.equal(invitationProblem('UNAUTHENTICATED',401).needsSignIn,true);
 assert.match(invitationProblem('INVITATION_INVALID_OR_EXPIRED',410).message,/ask your workspace administrator/i);
 assert.doesNotMatch(invitationProblem('internal database details',500).message,/internal database details/);
});

test('validate only invitation tokens and handle malformed links without crashing', () => {
 const token='a'.repeat(64);
 assert.equal(invitationFromHash('#'+token),token);
 assert.equal(invitationFromHash('#%E0%A4%A'),'');
 assert.equal(invitationFromHash('#'+'a'.repeat(31)),'');
 assert.equal(invitationToken('x'.repeat(257)),'');
 assert.equal(invitationToken('https://example.org/'+token),'');
});

test('retain only explicitly saved invitation state, expire it, and clear it', () => {
 const data=new Map();
 globalThis.window={sessionStorage:{getItem:key=>data.get(key),setItem:(key,value)=>data.set(key,value),removeItem:key=>data.delete(key)}};
 try {
  assert.equal(pendingInvitation(),null);
  retainInvitation('a'.repeat(64),true);
  assert.equal(pendingInvitation().resume,true);
  retainInvitation(pendingInvitation().token,false);
  assert.equal(pendingInvitation().resume,false);
  const key=data.keys().next().value;
  data.set(key,JSON.stringify({...pendingInvitation(),expiresAt:Date.now()-1}));
  assert.equal(pendingInvitation(),null);
  assert.equal(data.size,0);
  retainInvitation('b'.repeat(64),true);
  clearPendingInvitation();
  assert.equal(pendingInvitation(),null);
 } finally { delete globalThis.window; }
});

test('Ellie invitation guidance uses read and send grants supplied by the role catalogue', async () => {
 const { ellieRoleAccessSummary, workspaceRoleDetails } = await import('../client/src/lib/workspace-role-presentation.ts');
 assert.match(ellieRoleAccessSummary(undefined), /could not be checked/);
 assert.match(ellieRoleAccessSummary([]), /does not include access/);
 assert.match(ellieRoleAccessSummary([{key:'recommendation.read'}]), /cannot start a chat/);
 assert.match(ellieRoleAccessSummary([{key:'recommendation.read'},{key:'recommendation.generate'}]), /Can chat/);
 assert.equal(workspaceRoleDetails('ADMIN'), undefined);
 assert.equal(workspaceRoleDetails('VIEWER')?.label, 'Viewer');
});
