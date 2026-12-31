import { redactError } from './redact';

export type FailureCategory =
  | 'SESSION'
  | 'PERMISSION'
  | 'VALIDATION'
  | 'FIELD_NOT_FOUND'
  | 'RECORD_LOCKED'
  | 'MODAL'
  | 'TIMEOUT'
  | 'SHARING'
  | 'PACKAGE'
  | 'DATABASE_MISMATCH'
  | 'ISOLATION_DATA_CONFLICT'
  | 'ENVIRONMENT_VIEWPORT'
  | 'INFRASTRUCTURE_CACHE'
  | 'IDENTITY_GATE'
  | 'RECORD_NOT_RENDERED'
  | 'HARD_ACCESS_DENIAL'
  | 'SOFT_MARKER_FALSE_BLOCK'
  | 'ADMIN_RESTORE_FAILURE'
  | 'CRITICAL_ABORT'
  | 'UNKNOWN';

export interface FailureAnalysis {
  category: FailureCategory;
  message: string;
  suggestedFix: string;
  canonicalResult: 'FAIL' | 'BLOCKED' | 'NOT APPLICABLE';
}

export function classifyFailure(error: unknown, pageText?: string): FailureAnalysis {
  const msg = redactError(error);
  const combined = `${msg} ${pageText || ''}`.toLowerCase();

  if (/critical_abort|org_id_mismatch|admin_restore_exhausted|secret_exposure/i.test(combined)) {
    return {
      category: 'CRITICAL_ABORT',
      message: msg,
      suggestedFix: 'Critical safety abort triggered. Inspect org allowlist, admin session, and retry-log.json.',
      canonicalResult: 'BLOCKED',
    };
  }
  if (/hard_access_denial|page not found|couldn'?t find the record|you do not have the level of access/i.test(combined)) {
    return {
      category: 'HARD_ACCESS_DENIAL',
      message: msg,
      suggestedFix: 'User lacks access to this record/page (hard access denial — NOT APPLICABLE, not a UI defect).',
      canonicalResult: 'NOT APPLICABLE',
    };
  }
  if (/soft_marker_false_block|data not available/i.test(combined)) {
    return {
      category: 'SOFT_MARKER_FALSE_BLOCK',
      message: msg,
      suggestedFix: 'Transient "Data Not Available" banner detected. Eligible for infra-only retry (never N/A).',
      canonicalResult: 'BLOCKED',
    };
  }
  if (/identity_gate|identity gate failed|login as banner/i.test(combined)) {
    return {
      category: 'IDENTITY_GATE',
      message: msg,
      suggestedFix: 'Login As identity gate did not confirm exact target Test user. Re-verify Login As permissions.',
      canonicalResult: 'BLOCKED',
    };
  }
  if (/admin_restore_failure|admin restore failed/i.test(combined)) {
    return {
      category: 'ADMIN_RESTORE_FAILURE',
      message: msg,
      suggestedFix: 'Could not cleanly restore Admin session after Login As; context recovery required.',
      canonicalResult: 'BLOCKED',
    };
  }
  if (/record_not_rendered|positive page anchor/i.test(combined)) {
    return {
      category: 'RECORD_NOT_RENDERED',
      message: msg,
      suggestedFix: 'Lightning page anchor did not render before negative check; retry as infra settle issue.',
      canonicalResult: 'BLOCKED',
    };
  }
  if (/soql execution failed|database_mismatch|verifydatabase/i.test(combined)) {
    return {
      category: 'DATABASE_MISMATCH',
      message: msg,
      suggestedFix: 'UI succeeded but persisted database state differed. Check triggers, flows, or validation rules.',
      canonicalResult: 'FAIL',
    };
  }
  if (/unable_to_lock_row|row lock|unable to obtain exclusive access/i.test(combined)) {
    return {
      category: 'ISOLATION_DATA_CONFLICT',
      message: msg,
      suggestedFix: 'Concurrent test workers modified the same record. Isolate test data with QA_PREFIX or workers=1.',
      canonicalResult: 'BLOCKED',
    };
  }
  if (/stale element|detached from dom/i.test(combined)) {
    return {
      category: 'INFRASTRUCTURE_CACHE',
      message: msg,
      suggestedFix: 'Transient LWC/Aura DOM re-render detached element. Eligible for infra retry.',
      canonicalResult: 'BLOCKED',
    };
  }
  if (/outside of the viewport|element is not visible|obscured by/i.test(combined)) {
    return {
      category: 'ENVIRONMENT_VIEWPORT',
      message: msg,
      suggestedFix: 'Scroll target into view or verify viewport size (1920x1080).',
      canonicalResult: 'FAIL',
    };
  }
  if (/session|login|expired|invalid session|secur\/login|err_aborted/i.test(combined)) {
    return {
      category: 'SESSION',
      message: msg,
      suggestedFix:
        'Increase E2E_SESSION_TIMEOUT_MINUTES or enable session refresh; verify org session settings.',
      canonicalResult: 'BLOCKED',
    };
  }
  if (/insufficient|privileges|no access|field_custom_validation_exception/i.test(combined)) {
    if (/field_custom_validation_exception|validation rule/i.test(combined)) {
      return {
        category: 'VALIDATION',
        message: msg,
        suggestedFix: 'Adjust test data to satisfy VR or assert expected error text.',
        canonicalResult: 'FAIL',
      };
    }
    return {
      category: 'PERMISSION',
      message: msg,
      suggestedFix: 'Check persona Profile/PS/sharing for this object and field.',
      canonicalResult: 'FAIL',
    };
  }
  if (/locked for editing|approval/i.test(combined)) {
    return {
      category: 'RECORD_LOCKED',
      message: msg,
      suggestedFix: 'Create a new test record not in approval.',
      canonicalResult: 'BLOCKED',
    };
  }
  if (/timeout|timed out/i.test(combined)) {
    return {
      category: 'TIMEOUT',
      message: msg,
      suggestedFix: 'Increase actionTimeout or investigate slow org / heavy page.',
      canonicalResult: 'BLOCKED',
    };
  }
  if (/don'?t have access to this record|sharing/i.test(combined)) {
    return {
      category: 'SHARING',
      message: msg,
      suggestedFix: 'Verify OWD and sharing rules for the owning user vs persona.',
      canonicalResult: 'FAIL',
    };
  }
  if (/app not available|package|namespace/i.test(combined)) {
    return {
      category: 'PACKAGE',
      message: msg,
      suggestedFix: 'Assign package license to persona or skip package-owned tests.',
      canonicalResult: 'BLOCKED',
    };
  }

  return {
    category: 'UNKNOWN',
    message: msg,
    suggestedFix: 'Review screenshot, trace, and Salesforce debug logs.',
    canonicalResult: 'FAIL',
  };
}
