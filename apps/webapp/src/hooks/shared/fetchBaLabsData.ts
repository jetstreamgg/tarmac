import { fetchJson } from './fetchJson';

/** The envelope of BA Labs' data API; a failed request carries no `data`. */
type BaLabsDataEnvelope<T> = { data?: T | null; status?: number; success?: boolean };

/** A request BA Labs' data API answered with an error envelope, or with no data. */
export class BaLabsDataError extends Error {
  constructor(
    label: string,
    /** The envelope's own status; undefined when the body is not an envelope. */
    readonly status?: number
  ) {
    super(`${label} error: ${status ?? 'no data'}`);
    this.name = 'BaLabsDataError';
  }
}

/** GET a BA Labs data API document and unwrap its envelope, rejecting an error envelope. */
export async function fetchBaLabsData<T>(url: URL, label: string): Promise<T> {
  const body = await fetchJson<BaLabsDataEnvelope<T>>(url, { label });
  if (!body?.success || body.data === undefined || body.data === null) {
    throw new BaLabsDataError(label, body?.status);
  }
  return body.data;
}
