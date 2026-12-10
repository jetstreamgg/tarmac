import { fetchJson } from './fetchJson';

/** The envelope of BA Labs' data API; a failed request carries no `data`. */
type BaLabsDataEnvelope<T> = { data?: T | null; status?: number; success?: boolean };

/** GET a BA Labs data API document and unwrap its envelope, rejecting an error envelope. */
export async function fetchBaLabsData<T>(url: URL, label: string): Promise<T> {
  const body = await fetchJson<BaLabsDataEnvelope<T>>(url, { label });
  if (!body?.success || body.data === undefined || body.data === null) {
    throw new Error(`${label} error: ${body?.status ?? 'no data'}`);
  }
  return body.data;
}
