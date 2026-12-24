create index if not exists ellie_conversations_actor_id_idx
  on public.ellie_conversations (actor_id);
create index if not exists ellie_conversation_messages_actor_id_idx
  on public.ellie_conversation_messages (actor_id);
create index if not exists ellie_conversation_messages_conversation_tenant_fk_idx
  on public.ellie_conversation_messages (conversation_id, organization_id);
