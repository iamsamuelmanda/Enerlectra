type SafetyCheck = {check_key:string;passed:boolean;evidence:unknown;attempt_number?:number};

function validEvidence(item: unknown): boolean {
  if (item === null || typeof item !== 'object' || Array.isArray(item)) return false;
  const { type, reference } = item as Record<string, unknown>;
  return typeof type === 'string' && type.trim().length > 0
    && typeof reference === 'string' && reference.trim().length > 0;
}

/** Input order is not authoritative. The database allocates the revision number. */
export function readRemoteSafetyChecklist<T extends SafetyCheck,R extends {key:string}>(
  checks:readonly T[], requirements:readonly R[], retriesEnabled:boolean,
) {
  const latest = new Map<string,T>();
  const conflicts = new Set<string>();
  for (const check of checks) {
    const attempt = retriesEnabled ? check.attempt_number : 1;
    if (!Number.isSafeInteger(attempt) || (attempt ?? 0) < 1) {
      conflicts.add(check.check_key);
      continue;
    }
    const previous = latest.get(check.check_key);
    const previousAttempt = previous ? (retriesEnabled ? previous.attempt_number ?? 0 : 1) : 0;
    if (!previous || attempt! > previousAttempt) latest.set(check.check_key,check);
    else if (attempt === previousAttempt) conflicts.add(check.check_key);
  }
  const passed=(key:string)=>{
    const check=latest.get(key);
    return !conflicts.has(key)&&check?.passed===true&&Array.isArray(check.evidence)&&check.evidence.length>0&&check.evidence.every(validEvidence);
  };
  return {
    latest,
    failed:requirements.some(({key})=>conflicts.has(key)||latest.has(key)&&!passed(key)),
    requiredComplete:requirements.length>0&&requirements.every(({key})=>passed(key)),
    pickable:requirements.filter(({key})=>retriesEnabled||!latest.has(key)),
  };
}
