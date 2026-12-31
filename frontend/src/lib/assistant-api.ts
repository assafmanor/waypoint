// The app's own calls for connecting assistants (ADR-0245).
import {
  assistantConnectionSchema,
  assistantPermissionRequestSchema,
  type AssistantConnection,
  type AssistantPermissionRequest,
  type GrantAssistantInput,
} from '@waypoint/shared';
import { API_BASE_URL, ApiError, apiFetch, HTTP_METHOD, readJson, throwApiError } from './api';

const CONNECTIONS = `${API_BASE_URL}/me/assistants`;
const requestUrl = (id: string) =>
  `${API_BASE_URL}/me/assistant-requests/${encodeURIComponent(id)}`;

export async function fetchAssistantConnections(): Promise<AssistantConnection[]> {
  const res = await apiFetch(CONNECTIONS);
  if (!res.ok) return throwApiError(res);
  return assistantConnectionSchema.array().parse(await readJson(res));
}

/** A 404 is tolerated: already disconnected is what was asked for. */
export async function disconnectAssistant(id: string): Promise<void> {
  const res = await apiFetch(`${CONNECTIONS}/${encodeURIComponent(id)}`, {
    method: HTTP_METHOD.DELETE,
  });
  if (!res.ok && res.status !== 404) return throwApiError(res);
}

export async function fetchPermissionRequest(id: string): Promise<AssistantPermissionRequest> {
  const res = await apiFetch(requestUrl(id));
  if (!res.ok) return throwApiError(res);
  return assistantPermissionRequestSchema.parse(await readJson(res));
}

async function answer(id: string, verb: 'grant' | 'decline', input?: GrantAssistantInput) {
  const res = await apiFetch(`${requestUrl(id)}/${verb}`, {
    method: HTTP_METHOD.POST,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input ?? {}),
  });
  if (!res.ok) return throwApiError(res);
  return ((await readJson(res)) as { redirectUrl: string }).redirectUrl;
}

/** Both answers return the address that takes the person back to their assistant. */
export const grantAssistant = (id: string, input: GrantAssistantInput) =>
  answer(id, 'grant', input);
export const declineAssistant = (id: string) => answer(id, 'decline');

/** Expired, answered, unknown and someone else's all read the same, on purpose. */
export const isRequestGoneError = (err: unknown): boolean =>
  err instanceof ApiError && err.status === 404;
