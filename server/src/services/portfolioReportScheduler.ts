import type {SupabaseClient} from '@supabase/supabase-js';
import {PORTFOLIO_DELIVERY_NOTICE} from './portfolioDeliveryNotice.js';
import {PORTFOLIO_METRICS,validPortfolioDimensions} from './portfolioReporting.js';

type DueSchedule = {
  id: string;
  organization_id: string;
  report_id: string;
  next_run_at: string;
};

type Options = {
  limit?: number;
  now?: Date;
  onError?: (error: Error) => void;
};

function metricAllowed(
  metric: (typeof PORTFOLIO_METRICS)[number],
  recipientPermissions: Set<string>,
  organizationCapabilities: Set<string>,
): boolean {
  if (!recipientPermissions.has(metric.permission)) return false;
  if ('capability' in metric && !organizationCapabilities.has(metric.capability)) return false;
  return true;
}

/**
 * Sends a due reminder to each recipient who can read a selected measure.
 * The reminder contains no figures or report title. Running the saved report
 * stays a separate action under the recipient's current access. Delivery is
 * committed together with schedule advancement for one due slot, so late
 * workers cannot create extra deliveries for that occurrence.
 */
export async function runDuePortfolioReportSchedules(
  serviceDb: SupabaseClient,
  options: Options = {},
): Promise<number> {
  const onError = options.onError ?? (() => {});
  const now = options.now ?? new Date();
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);

  const due = await serviceDb.rpc('due_portfolio_report_schedules', {p_limit: limit, p_now: now.toISOString()});
  if (due.error) throw due.error;
  const schedules: DueSchedule[] = Array.isArray(due.data) ? due.data : [];

  let processed = 0;
  for (const schedule of schedules) {
    try {
      await runSchedule(serviceDb, schedule, now);
      processed += 1;
    } catch (error) {
      onError(error instanceof Error ? error : new Error('PORTFOLIO_REPORT_SCHEDULE_RUN_FAILED'));
    }
  }
  return processed;
}

async function runSchedule(serviceDb: SupabaseClient, schedule: DueSchedule, now: Date): Promise<void> {
  const advance = async (deliveries: Array<{ recipient_actor_id: string; title: string; body: string }> = []): Promise<void> => {
    const completed = await serviceDb.rpc('complete_portfolio_report_occurrence', {
      p_organization_id: schedule.organization_id,
      p_schedule_id: schedule.id,
      p_expected_next_run_at: schedule.next_run_at,
      p_ran_at: now.toISOString(),
      p_deliveries: deliveries,
    });
    if (completed.error) throw completed.error;
  };

  const reportResult = await serviceDb.from('portfolio_report_definitions')
    .select('id,status,metrics,dimensions')
    .eq('organization_id', schedule.organization_id)
    .eq('id', schedule.report_id)
    .maybeSingle();
  if (reportResult.error) throw reportResult.error;
  const report = reportResult.data;
  if (!report || report.status !== 'ACTIVE') {
    // The report is paused or archived: skip this occurrence without notifying.
    await advance();
    return;
  }

  const selected = Array.isArray(report.metrics) ? report.metrics : [];
  const dimensions = Array.isArray(report.dimensions) ? report.dimensions : [];
  if (
    !selected.length
    || selected.some(key => typeof key !== 'string' || !PORTFOLIO_METRICS.some(metric => metric.key === key))
    || !validPortfolioDimensions(dimensions, selected as string[])
  ) {
    await advance();
    return;
  }

  const capabilitiesResult = await serviceDb.from('organization_capabilities')
    .select('capability_key,status')
    .eq('organization_id', schedule.organization_id);
  if (capabilitiesResult.error) throw capabilitiesResult.error;
  const organizationCapabilities = new Set(
    (capabilitiesResult.data ?? [])
      .filter((row: any) => row.status === 'ENABLED')
      .map((row: any) => row.capability_key as string),
  );

  const recipientsResult = await serviceDb.rpc('portfolio_report_recipients', {p_organization_id: schedule.organization_id});
  if (recipientsResult.error) throw recipientsResult.error;
  const recipientRows: Array<{recipient_actor_id: string; permission_key: string}> = Array.isArray(recipientsResult.data) ? recipientsResult.data : [];
  const permissionsByRecipient = new Map<string, Set<string>>();
  for (const row of recipientRows) {
    const permissions = permissionsByRecipient.get(row.recipient_actor_id) ?? new Set<string>();
    permissions.add(row.permission_key);
    permissionsByRecipient.set(row.recipient_actor_id, permissions);
  }
  const selectedMetrics = PORTFOLIO_METRICS.filter(metric => selected.includes(metric.key));
  const recipients = [...permissionsByRecipient.entries()].filter(([, permissions]) =>
    selectedMetrics.some(metric => metricAllowed(metric, permissions, organizationCapabilities)),
  );
  await advance(recipients.map(([recipientActorId]) => ({
    recipient_actor_id: recipientActorId, ...PORTFOLIO_DELIVERY_NOTICE,
  })));
}
