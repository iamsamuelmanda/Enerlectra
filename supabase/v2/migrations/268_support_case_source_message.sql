-- A WhatsApp message opens at most one support case. "Open a case" from a chat looks the case up
-- by details->>'source_message_id'; this index makes that lookup fast and stops two quick taps
-- from opening two cases for the same message.
create unique index if not exists customer_support_cases_source_message
  on public.customer_support_cases (organization_id, (details->>'source_message_id'))
  where details ? 'source_message_id';
