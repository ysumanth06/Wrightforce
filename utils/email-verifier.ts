import type { Connection } from 'jsforce';

export interface EmailVerificationResult {
  found: boolean;
  records: Array<{
    Subject?: string;
    ToAddress?: string;
    Status?: string;
    CreatedDate?: string;
    Id?: string;
  }>;
}

/**
 * Query EmailMessage for recent mail (optional RelatedTo / subject filter).
 */
export async function verifyEmailSent(
  conn: Connection,
  options: {
    relatedToId?: string;
    toAddress?: string;
    subjectContains?: string;
    withinSeconds?: number;
  } = {},
): Promise<EmailVerificationResult> {
  const within = options.withinSeconds ?? 120;
  const cutoff = new Date(Date.now() - within * 1000).toISOString();
  const esc = (s: string) => s.replace(/'/g, "\\'");

  let soql = `SELECT Id, Subject, ToAddress, Status, CreatedDate, RelatedToId FROM EmailMessage WHERE CreatedDate >= ${cutoff}`;
  if (options.relatedToId) {
    soql += ` AND RelatedToId = '${esc(options.relatedToId)}'`;
  }
  if (options.subjectContains) {
    soql += ` AND Subject LIKE '%${esc(options.subjectContains)}%'`;
  }
  soql += ` ORDER BY CreatedDate DESC LIMIT 10`;

  try {
    const res = await conn.query<{
      Id: string;
      Subject?: string;
      ToAddress?: string;
      Status?: string;
      CreatedDate?: string;
    }>(soql);
    let recs = res.records;
    if (options.toAddress) {
      const t = options.toAddress.toLowerCase();
      recs = recs.filter((r) => (r.ToAddress || '').toLowerCase().includes(t));
    }
    return { found: recs.length > 0, records: recs };
  } catch {
    return { found: false, records: [] };
  }
}
