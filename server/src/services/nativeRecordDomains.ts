// Domain-owned records and access rules shared by execution and read projections.
export const NATIVE_RECORD_DOMAINS={
 CUSTOMER_MANAGEMENT:{table:'customer_relationship_operations',read:'customer.read',write:'customer.write',fields:['operationType','customerId','title','details','ownerId','dueAt'],required:['operationType']},
 SITE_MANAGEMENT:{table:'site_inspections',read:'site.read',write:'site.write',fields:['siteId','inspectionType','title','details','ownerId','dueAt'],required:['siteId','inspectionType']},
 INSTALLATION:{table:'installation_orders',read:'site.read',write:'work.execute',fields:['customerId','siteId','title','details','ownerId','dueAt'],required:['customerId','siteId']},
 COMMISSIONING:{table:'commissioning_runs',read:'site.read',write:'work.execute',fields:['siteId','installationOrderId','title','details','ownerId','dueAt'],required:['siteId']},
 WARRANTY:{table:'warranty_claims',read:'customer.read',write:'work.execute',fields:['customerId','siteId','assetId','defectDescription','title','details','ownerId','dueAt'],required:['defectDescription']},
 MAINTENANCE:{table:'maintenance_plans',read:'site.read',write:'work.execute',fields:['siteId','assetId','maintenanceType','recurrence','title','details','ownerId','dueAt'],required:['siteId','maintenanceType']},
 FIELD_SERVICE:{table:'field_service_orders',read:'site.read',write:'work.execute',fields:['customerId','siteId','assetId','assignedTo','scheduledStart','scheduledEnd','title','details','ownerId','dueAt'],required:['siteId']},
 PAYMENT_RECONCILIATION:{table:'payment_reconciliation_cases',read:'organization.manage',write:'organization.manage',fields:['customerId','providerKey','providerTransactionReference','settlementReference','transactionAmount','settlementAmount','currency','title','details','ownerId','dueAt'],required:['providerTransactionReference','transactionAmount','currency']},
 CUSTOMER_SUPPORT:{table:'customer_support_cases',read:'customer.read',write:'work.execute',fields:['customerId','siteId','assetId','category','priority','title','details','ownerId','dueAt'],required:['customerId','category']},
 REMOTE_SERVICE:{table:'remote_service_sessions',read:'site.read',write:'organization.manage',fields:['siteId','assetId','sessionType','title','details','ownerId','dueAt'],required:['siteId','assetId','sessionType']},
 MONITORING:{table:'monitoring_alerts',read:'situation.read',write:'work.execute',fields:['siteId','assetId','sourceKey','severity','alertCode','observedAt','title','details','ownerId','dueAt'],required:['sourceKey','severity','alertCode','observedAt']},
 CONTRACT_MANAGEMENT:{table:'contracts',read:'customer.read',write:'organization.manage',fields:['customerId','siteId','contractReference','contractType','effectiveFrom','effectiveTo','obligations','title','details','ownerId','dueAt'],required:['contractType']},
 PORTFOLIO_REPORTING:{table:'portfolio_report_definitions',read:'work.read',write:'organization.manage',fields:['reportKey','metrics','dimensions','filters','title','details','ownerId','dueAt'],required:['reportKey']}
} as const;
