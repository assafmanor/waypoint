// Answering a change an assistant asked for (ADR-0245). Both answers return the request as it
// now stands: another window, or the assistant's own box, may have answered first.
import { approvalViewSchema, type ApprovalView } from '@waypoint/shared';
import { API_BASE_URL, ApiError, apiFetch, HTTP_METHOD, readJson, throwApiError } from './api';

export type ApprovalAnswer = 'approve' | 'decline';

const approvalUrl = (id: string) =>
  `${API_BASE_URL}/me/assistant-approvals/${encodeURIComponent(id)}`;

async function read(res: Response): Promise<ApprovalView> {
  if (!res.ok) return throwApiError(res);
  return approvalViewSchema.parse(await readJson(res));
}

export const fetchApproval = async (id: string): Promise<ApprovalView> =>
  read(await apiFetch(approvalUrl(id)));

export const answerApproval = async (id: string, answer: ApprovalAnswer): Promise<ApprovalView> =>
  read(await apiFetch(`${approvalUrl(id)}/${answer}`, { method: HTTP_METHOD.POST }));

/** The server answered, so it is not still working on it. */
export const isApprovalRefusedError = (err: unknown): boolean => err instanceof ApiError;

/** Someone else's request and one that never existed read the same, on purpose. */
export const isApprovalGoneError = (err: unknown): boolean =>
  err instanceof ApiError && err.status === 404;
